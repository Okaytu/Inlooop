-- Fixes from the Phase 6 review.

-- 1. An approved task stays approved: only its creator reopens it, and reopen_task asks why.
-- Assignees can still take back a task they sent for review.
create or replace function private.guard_task() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is not null then
    if old.created_by <> (select auth.uid()) then
      if (new.title, new.description, new.priority, new.start_date, new.due_date, new.tags, new.private)
         is distinct from (old.title, old.description, old.priority, old.start_date, old.due_date, old.tags, old.private) then
        raise exception using errcode = '42501', message = 'Only the person who created this task can change it.';
      end if;
      if old.status = 'done' and new.status <> 'done' then
        raise exception using errcode = '42501', message = 'Only the person who created this task can reopen it.';
      end if;
      if new.status = 'done' and old.status <> 'done' then
        new.status := 'in_review';
      end if;
    end if;
    if new.private and not old.private and coalesce((select private.my_role()), '') <> 'top_management' then
      raise exception using errcode = '42501', message = 'Only Top Management can make a task private.';
    end if;
  end if;
  new.updated_at := now();
  new.completed_at := case when new.status = 'done' then coalesce(old.completed_at, now()) end;
  return new;
end $$;

-- 2. Once an hour even when two asks arrive together: the update itself checks the time, so
-- the second waits for the first and then finds nothing to update.
create or replace function public.ask_for_update(p_task uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.can_see_task(p_task)
     or exists (select 1 from public.task_assignees where task_id = p_task and user_id = (select auth.uid())) then
    raise exception using errcode = '42501',
      message = 'Only the person who gave this task, a manager of the people on it or Top Management can ask for an update.';
  end if;
  if not exists (select 1 from public.tasks where id = p_task and status <> 'done' and deleted_at is null) then
    raise exception using errcode = '22023', message = 'This task is already done.';
  end if;
  update public.tasks set update_asked_at = now()
  where id = p_task and (update_asked_at is null or update_asked_at <= now() - interval '1 hour');
  if not found then
    raise exception using errcode = '22023', message = 'Someone asked for an update less than an hour ago.';
  end if;
  insert into public.messages (task_id, sender_id, kind, body) values (p_task, (select auth.uid()), 'activity', 'asked for an update');
end $$;

-- 3. A binned task's assignees are out of its chat (as in is_task_member), so no more chat
-- previews reach them either.
create or replace function private.task_members(p_task uuid) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select m.id from (
    select created_by as id from public.tasks where id = p_task
    union
    select a.user_id from public.task_assignees a join public.tasks t on t.id = a.task_id
    where a.task_id = p_task and t.deleted_at is null
  ) m join public.profiles p on p.id = m.id
  where p.deactivated_at is null
$$;

-- 4. When a delete, restore or reopen can't happen, say what actually changed.
create or replace function public.bin_task(p_task uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.tasks set deleted_at = now()
  where id = p_task and created_by = (select auth.uid()) and deleted_at is null
    and (select private.my_role()) is not null;
  if found then
    return;
  end if;
  if exists (select 1 from public.tasks where id = p_task and created_by = (select auth.uid()) and deleted_at is not null) then
    raise exception using errcode = '22023', message = 'This task is already in the bin.';
  end if;
  raise exception using errcode = '42501', message = 'Only the person who created this task can delete it.';
end $$;

create or replace function public.restore_task(p_task uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_deleted timestamptz;
begin
  select deleted_at into v_deleted from public.tasks
  where id = p_task and (select private.my_role()) is not null
    and (created_by = (select auth.uid()) or (select private.my_role()) = 'top_management');
  if not found then
    raise exception using errcode = '42501', message = 'Only the person who created this task or Top Management can restore it.';
  elsif v_deleted is null then
    raise exception using errcode = '22023', message = 'This task is already back in the task list.';
  elsif v_deleted <= now() - interval '30 days' then
    raise exception using errcode = '22023', message = 'This task has been in the bin for 30 days, so it can’t come back.';
  end if;
  update public.tasks set deleted_at = null where id = p_task;
end $$;

create or replace function public.reopen_task(p_task uuid, p_reason text) returns void
language plpgsql set search_path = '' as $$
declare
  v_status text;
  v_creator uuid;
begin
  if trim(coalesce(p_reason, '')) = '' then
    raise exception using errcode = '22023', message = 'Say what needs fixing.';
  end if;
  select status, created_by into v_status, v_creator from public.tasks where id = p_task and deleted_at is null;
  if not found or v_creator <> (select auth.uid()) then
    raise exception using errcode = '42501', message = 'Only the person who created this task can reopen it.';
  end if;
  if v_status not in ('in_review', 'done') then
    raise exception using errcode = '22023', message = 'This task is already open.';
  end if;
  update public.tasks set status = 'in_progress' where id = p_task;
  insert into public.messages (task_id, sender_id, body) values (p_task, (select auth.uid()), left(trim(p_reason), 4000));
end $$;
