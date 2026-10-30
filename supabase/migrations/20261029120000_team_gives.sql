-- A manager sees the work their people give out (the owner, 29 Oct 2026): as well as the tasks given to
-- anyone below them, the tasks anyone below them gave, to whoever it went (now that people give tasks
-- across teams, 20261029110000_peer_tasks.sql). Not a private task, and not one in the bin: as before.
-- So My team and the KPI pages (what someone gave) show it too; Deadlines stays the work given to your
-- people (the load they carry), and the chat stays the people on the task's own.
--
-- Copied from their newest versions (a later change to any must be carried over here):
--   private.can_see_task     20261023173601_history_extend_alerts.sql
--   private.visible_tasks    20261027140000_speed.sql
-- The two say the same thing, one task at a time and every task at once: change them together.

create or replace function private.can_see_task(p_task uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.tasks where id = p_task and deleted_at is not null)
      then (select private.my_role()) = 'top_management' or private.is_task_creator(p_task)
    else case (select private.my_role())
      when 'top_management' then true
      when 'manager' then private.is_task_member(p_task) or exists (
        select 1 from public.tasks t cross join lateral (select private.below((select auth.uid())) as team) b
        where t.id = p_task and not t.private
          and (t.created_by = any (b.team)
            or exists (select 1 from public.task_assignees a where a.task_id = p_task and a.user_id = any (b.team))))
      when 'employee' then private.is_task_member(p_task)
      else false
    end
  end
$$;

create or replace function private.visible_tasks() returns table (id uuid, member boolean)
language plpgsql stable set search_path = '' set plan_cache_mode = force_custom_plan as $$
declare
  v_me uuid := (select auth.uid());
  v_role text := (select private.my_role());
  v_team uuid[];
begin
  if v_role is null then
    return;
  end if;
  if v_role = 'top_management' then
    return query
      select t.id, t.created_by = v_me
        or (t.deleted_at is null and t.id in (select a.task_id from public.task_assignees a where a.user_id = v_me))
      from public.tasks t;
    return;
  end if;
  if v_role = 'manager' then
    v_team := private.below(v_me);
  end if;
  return query
    with cand as (
      select t.id from public.tasks t where t.created_by = v_me
      union select a.task_id from public.task_assignees a where a.user_id = v_me
      union select a.task_id from public.task_assignees a where v_role = 'manager' and a.user_id = any (v_team)
      union select t.id from public.tasks t where v_role = 'manager' and t.created_by = any (v_team)
    )
    select t.id, t.created_by = v_me
      or (t.deleted_at is null and t.id in (select a.task_id from public.task_assignees a where a.user_id = v_me))
    from cand c join public.tasks t on t.id = c.id
    where t.created_by = v_me
      or (t.deleted_at is null and (
        t.id in (select a.task_id from public.task_assignees a where a.user_id = v_me)
        or (v_role = 'manager' and not t.private
          and (t.created_by = any (v_team)
            or t.id in (select a.task_id from public.task_assignees a where a.user_id = any (v_team))))));
end $$;
