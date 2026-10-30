-- Done work stays with the person who did it (the owner, 27 Oct 2026: "Block it once they did work"). The
-- creator of a task could take someone off it after they had finished it, and the work left their KPI
-- page, the same as deleting the task (20261027090000_done_work_counts.sql). Now nobody signed in can take
-- a person off a task they worked on: it is finished (everyone on it shares that), or they handed it in for
-- review at some point, or they logged time on it. Before that, changing who is on a task works as it always has; the task's creator is
-- never held (their own tasks don't count in their numbers).
--
-- Exceptions: deactivating someone still moves their open tasks to the person taking over (that work then
-- shows as the leaver's history only), and erasing a task or a person with the secret key (nobody signed
-- in) still takes its rows.
--
-- Copied from its newest version (a later change must be carried over here):
--   public.deactivate_user  20261018085948_orgchart.sql

create function private.worked_on(p_task uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.tasks t
    where t.id = p_task and t.created_by <> p_user
      and (t.completed_at is not null
        or exists (select 1 from private.task_events e where e.task_id = t.id and e.kind = 'submitted' and e.actor_id = p_user)
        or exists (select 1 from public.time_entries te where te.task_id = t.id and te.user_id = p_user)))
$$;

create function private.keep_worker() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is not null and current_setting('inloop.handover', true) is distinct from 'on'
     and private.worked_on(old.task_id, old.user_id) then
    raise exception using errcode = '42501', message = format(
      '%s has done work on this task, so they stay on it. That work counts in their numbers.',
      (select full_name from public.profiles where id = old.user_id));
  end if;
  return old;
end $$;

create trigger keep_worker before delete on public.task_assignees
  for each row execute function private.keep_worker();

revoke all on function private.worked_on(uuid, uuid), private.keep_worker() from public, anon, authenticated;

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
  if exists (select 1 from public.profiles where id = p_user and is_owner) then
    raise exception using errcode = '22023', message = 'The owner can''t be deactivated. Hand over ownership first.';
  end if;
  if p_to = p_user or not exists (select 1 from public.profiles where id = p_to and deactivated_at is null) then
    raise exception using errcode = '22023', message = 'Choose an active person to take over.';
  end if;
  v_private_owner := case when (select role from public.profiles where id = p_to) = 'top_management' then p_to
    else (select auth.uid()) end;

  update public.time_entries set minutes = private.timer_minutes(started_at) where user_id = p_user and minutes is null;
  -- Before their assignments go: taking them off a task would unassign these items.
  update public.checklist_items c
  set assignee_id = case when not t.private then p_to when t.created_by <> p_user then t.created_by else v_private_owner end
  from public.tasks t
  where t.id = c.task_id and c.assignee_id = p_user and t.status <> 'done';

  insert into public.task_assignees (task_id, user_id)
  select a.task_id, case when not t.private then p_to when t.created_by <> p_user then t.created_by else v_private_owner end
  from public.task_assignees a join public.tasks t on t.id = a.task_id
  where a.user_id = p_user and t.status <> 'done'
  on conflict do nothing;
  -- Their open work moves on even where they had done some (private.keep_worker).
  perform set_config('inloop.handover', 'on', true);
  delete from public.task_assignees a using public.tasks t
  where t.id = a.task_id and a.user_id = p_user and t.status <> 'done';
  perform set_config('inloop.handover', '', true);
  update public.tasks set created_by = case when private then v_private_owner else p_to end
  where created_by = p_user and status <> 'done';
  update public.profiles set manager_id = p_to where manager_id = p_user and deactivated_at is null;
  update public.profiles set deactivated_at = now() where id = p_user;
end $$;
