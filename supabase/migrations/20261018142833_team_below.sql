-- Managers see the work of everyone below them, not only the people who report straight to them
-- (owner, 18 Oct 2026). With X, Y and Z under M, M sees every task they're on, tasks they work on
-- together included, and the same for their own reports, all the way down. Top management already
-- sees everything; private tasks stay top management's alone. Who may give tasks to whom doesn't
-- change here (X giving Y a task is held until after Phase 12).
--
-- Rebuilt from their latest versions: can_see_task (20261017093758_main_page.sql) and team_overview
-- (20261018122733_timebudget.sql). A later change to either must be carried over here.

-- Everyone below someone, down the manager chain. ponytail: walks the chain on each call, plenty for a
-- company's few dozen people; a closure table if it ever reaches thousands.
create function private.below(p_boss uuid) returns uuid[]
language sql stable security definer set search_path = '' as $$
  with recursive down (id, depth) as (
    select id, 1 from public.profiles where manager_id = p_boss
    union all
    select p.id, d.depth + 1 from public.profiles p join down d on p.manager_id = d.id
    where d.depth < 50 -- a loop in the chain can't run forever
  )
  select coalesce(array_agg(distinct id), '{}') from down
$$;

-- Your team, for the main page's "My team" tab: everyone below you.
create function public.my_team() returns uuid[]
language sql stable security definer set search_path = '' as $$
  select case when (select private.my_role()) is null then '{}'::uuid[] else private.below((select auth.uid())) end
$$;

-- Who sees a task: as before, with "assigned to someone below you" in place of "assigned to someone
-- who reports to you".
create or replace function private.can_see_task(p_task uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case (select private.my_role())
    when 'top_management' then true
    when 'manager' then private.is_task_member(p_task) or (
      exists (select 1 from public.tasks where id = p_task and not private)
      and exists (
        select 1 from public.task_assignees a
        where a.task_id = p_task and a.user_id = any (private.below((select auth.uid())))))
    when 'employee' then private.is_task_member(p_task)
    else false
  end
$$;

-- The team overview: a manager's cards are everyone below them.
create or replace function public.team_overview()
returns table (
  id uuid, full_name text, avatar_path text, role text, manager_id uuid, away_until date,
  open_assigned int, in_review int, done_7d int, overdue int, minutes_7d int, running boolean,
  planned_open_min int, spent_open_min int
)
language sql stable set search_path = '' as $$
  with today as (
    select (now() at time zone 'Asia/Kolkata')::date as d
  ), work as (
    select a.user_id,
      count(*) filter (where t.status <> 'done') as open_assigned,
      count(*) filter (where t.status = 'in_review') as in_review,
      count(*) filter (where t.status = 'done' and (t.completed_at at time zone 'Asia/Kolkata')::date >= today.d - 6) as done_7d,
      count(*) filter (where t.status <> 'done' and t.due_date < today.d) as overdue,
      sum(a.planned_min) filter (where t.status <> 'done') as planned_open_min,
      sum(s.minutes) filter (where t.status <> 'done' and a.planned_min is not null) as spent_open_min
    from public.task_assignees a join public.tasks t on t.id = a.task_id cross join today
    cross join lateral (select sum(e.minutes) as minutes from public.time_entries e
      where e.task_id = a.task_id and e.user_id = a.user_id) s
    where t.deleted_at is null
    group by a.user_id
  ), logged as (
    select e.user_id,
      sum(coalesce(e.minutes, least(greatest(round(extract(epoch from now() - e.started_at) / 60), 1), 1440)))
        filter (where (e.started_at at time zone 'Asia/Kolkata')::date >= today.d - 6) as minutes_7d,
      bool_or(e.minutes is null) as running
    from public.time_entries e join public.tasks t on t.id = e.task_id cross join today
    where t.deleted_at is null
    group by e.user_id
  )
  select p.id, p.full_name, p.avatar_path, p.role, p.manager_id, p.away_until,
    coalesce(w.open_assigned, 0)::int, coalesce(w.in_review, 0)::int, coalesce(w.done_7d, 0)::int,
    coalesce(w.overdue, 0)::int, coalesce(l.minutes_7d, 0)::int, coalesce(l.running, false),
    coalesce(w.planned_open_min, 0)::int, coalesce(w.spent_open_min, 0)::int
  from public.profiles p
  left join work w on w.user_id = p.id
  left join logged l on l.user_id = p.id
  where p.deactivated_at is null and p.id <> (select auth.uid())
    and case (select private.my_role())
      when 'top_management' then true
      when 'manager' then p.id = any (private.below((select auth.uid())))
      else false
    end
  order by p.full_name
$$;

revoke all on function private.below(uuid), public.my_team() from public, anon, authenticated;
grant execute on function private.below(uuid) to authenticated; -- team_overview runs as the person; it reveals only the reporting lines everyone can already read
grant execute on function public.my_team() to authenticated;
