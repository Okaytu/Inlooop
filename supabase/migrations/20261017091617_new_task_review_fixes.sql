-- Fixes from the Phase 5 review.

-- 1. Deactivating someone mustn't hand private work to whoever takes over: that could be
-- the very manager it is hidden from. Private tasks they were on go back to the task's
-- creator. Private tasks they created go to the replacement only if that person is Top
-- Management, otherwise to the Top Management person doing the deactivation.
create or replace function public.deactivate_user(p_user uuid, p_to uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_private_owner uuid;
begin
  if (select private.my_role()) is distinct from 'top_management' then
    raise exception using errcode = '42501', message = 'Only Top Management can deactivate people.';
  end if;
  if p_user = (select auth.uid()) then
    raise exception using errcode = '22023', message = 'You can''t deactivate yourself.';
  end if;
  if not exists (select 1 from public.profiles where id = p_user and deactivated_at is null) then
    raise exception using errcode = '22023', message = 'This person is already deactivated.';
  end if;
  if p_to = p_user or not exists (select 1 from public.profiles where id = p_to and deactivated_at is null) then
    raise exception using errcode = '22023', message = 'Choose an active person to take over.';
  end if;
  v_private_owner := case when (select role from public.profiles where id = p_to) = 'top_management' then p_to
    else (select auth.uid()) end;

  insert into public.task_assignees (task_id, user_id)
  select a.task_id, case when not t.private then p_to when t.created_by <> p_user then t.created_by else v_private_owner end
  from public.task_assignees a join public.tasks t on t.id = a.task_id
  where a.user_id = p_user and t.status <> 'done'
  on conflict do nothing;
  delete from public.task_assignees a using public.tasks t
  where t.id = a.task_id and a.user_id = p_user and t.status <> 'done';
  update public.tasks set created_by = case when private then v_private_owner else p_to end
  where created_by = p_user and status <> 'done';
  update public.profiles set manager_id = p_to where manager_id = p_user and deactivated_at is null;
  update public.profiles set deactivated_at = now() where id = p_user;
end $$;

-- 2. Files are readable only if stored after their task was made, so a re-used task id
-- can't bring back files a deleted task left behind.
drop policy "Inloop: task members read files" on storage.objects;
create policy "Inloop: task members read files" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'attachments' and private.is_task_member(private.task_of(name))
    and created_at >= (select t.created_at from public.tasks t where t.id = private.task_of(name)));

-- 3. A retried save is accepted only if it is the task the first try saved. Before, a
-- retry with edited details (made private, other people…) was "created" on screen while
-- the database kept the first version.
create or replace function public.create_task(p_id uuid, p_title text, p_description text, p_priority text,
  p_due_date date, p_assignees uuid[], p_start_date date default null, p_tags text[] default '{}',
  p_private boolean default false)
returns void language plpgsql set search_path = '' as $$
declare
  v_tags text[];
begin
  if coalesce(cardinality(p_assignees), 0) = 0 then
    raise exception using errcode = '22023', message = 'Assign the task to at least one person.';
  end if;
  if exists (select 1 from unnest(p_assignees) a where not private.can_assign(a)) then
    raise exception using errcode = '42501', message = 'You can assign yourself and people on your team.';
  end if;
  if coalesce(p_private, false) and coalesce((select private.my_role()), '') <> 'top_management' then
    raise exception using errcode = '42501', message = 'Only Top Management can make a task private.';
  end if;
  if p_start_date > p_due_date then
    raise exception using errcode = '22023', message = 'The start date is after the due date.';
  end if;
  select coalesce(array_agg(t order by i), '{}') into v_tags
  from (
    select distinct on (lower(btrim(t))) btrim(t) as t, i
    from unnest(coalesce(p_tags, '{}')) with ordinality as u (t, i)
    where btrim(coalesce(t, '')) <> ''
    order by lower(btrim(t)), i
  ) kept;
  if cardinality(v_tags) > 10 then
    raise exception using errcode = '22023', message = 'Use up to 10 tags.';
  end if;
  if exists (select 1 from unnest(v_tags) t where char_length(t) > 24) then
    raise exception using errcode = '22023', message = 'Keep each tag to 24 characters.';
  end if;
  -- Not "on conflict": that also applies the read rule to the new row, and a task isn't
  -- visible to its creator until it exists.
  begin
    insert into public.tasks (id, title, description, priority, start_date, due_date, tags, private, created_by)
    values (p_id, trim(p_title), coalesce(p_description, ''), coalesce(p_priority, 'medium'), p_start_date, p_due_date,
      v_tags, coalesce(p_private, false), (select auth.uid()));
  exception when unique_violation then
    if exists (
      select 1 from public.tasks
      where id = p_id and created_by = (select auth.uid())
        and (title, description, priority, start_date, due_date, tags, private) is not distinct from
          (trim(p_title), coalesce(p_description, ''), coalesce(p_priority, 'medium'), p_start_date, p_due_date, v_tags,
           coalesce(p_private, false))
    ) and (select array_agg(user_id order by user_id) from public.task_assignees where task_id = p_id)
      is not distinct from (select array_agg(distinct a order by a) from unnest(p_assignees) a) then
      return; -- the same save again: the first one created it
    end if;
    raise exception using errcode = '22023', message = 'This task was already saved, without your latest changes.';
  end;
  insert into public.task_assignees (task_id, user_id) select distinct p_id, a from unnest(p_assignees) a;
end $$;
