-- New task for real: start dates, tags, private tasks, and the assign list with each
-- person's workload and leave.

-- Tags: up to 10, each 1–24 characters, trimmed, no repeats in any case.
create function private.valid_tags(p_tags text[]) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(cardinality(p_tags), 0) <= 10
    and not exists (select 1 from unnest(p_tags) t where t is null or t <> btrim(t) or char_length(t) not between 1 and 24)
    and (select count(distinct lower(t)) from unnest(p_tags) t) = coalesce(cardinality(p_tags), 0)
$$;

alter table public.tasks
  add column start_date date,
  add column tags text[] not null default '{}' check (private.valid_tags(tags)),
  add column private boolean not null default false, -- Top Management only; hidden from the assignees' managers
  add constraint tasks_dates_in_order check (start_date is null or due_date is null or start_date <= due_date);

-- Private tasks: managers no longer see them through their reports. Their members (creator
-- and assignees) and Top Management still do.
create or replace function private.can_see_task(p_task uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case (select private.my_role())
    when 'top_management' then true
    when 'manager' then private.is_task_member(p_task) or (
      exists (select 1 from public.tasks where id = p_task and not private)
      and exists (
        select 1 from public.task_assignees a join public.profiles p on p.id = a.user_id
        where a.task_id = p_task and p.manager_id = (select auth.uid())))
    when 'employee' then private.is_task_member(p_task)
    else false
  end
$$;

-- Only Top Management makes private tasks, even when inserting straight through the API.
drop policy "Create tasks as yourself" on public.tasks;
create policy "Create tasks as yourself" on public.tasks
  for insert to authenticated
  with check (
    created_by = (select auth.uid()) and (select private.my_role()) is not null
    and (not private or (select private.my_role()) = 'top_management'));

grant insert (start_date, tags, private) on public.tasks to authenticated;

-- create_task gains the start date, tags and the private flag (new arguments default, so
-- older calls keep working). Tags are tidied here: trimmed, blanks and repeats dropped.
drop function public.create_task(uuid, text, text, text, date, uuid[]);
create function public.create_task(p_id uuid, p_title text, p_description text, p_priority text,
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
    return; -- a retried submit: the first one created it
  end;
  insert into public.task_assignees (task_id, user_id) select distinct p_id, a from unnest(p_assignees) a;
end $$;

-- The assign list: the people you may assign, with their workload and leave, as people()
-- counts them. Replaces assignable_users, which nothing calls.
drop function public.assignable_users();
create function public.assignable_people()
returns table (
  id uuid, full_name text, email text, role text, manager_id uuid, avatar_path text, away_until date,
  joined_at timestamptz, deactivated_at timestamptz, open_assigned int, open_created int, late int
)
language sql stable set search_path = '' as $$
  select p.* from public.people() p where private.can_assign(p.id) order by p.full_name
$$;

revoke all on function private.valid_tags(text[]),
  public.create_task(uuid, text, text, text, date, uuid[], date, text[], boolean), public.assignable_people()
  from public, anon, authenticated;
grant execute on function private.valid_tags(text[]) to authenticated; -- the tags check runs as the person saving
grant execute on function public.create_task(uuid, text, text, text, date, uuid[], date, text[], boolean),
  public.assignable_people() to authenticated;
