-- Fast reads for the main page and the KPI cards (the owner, 24 Oct 2026: "tons of tasks" and the live
-- statement timeouts). Same rows, same fields.
--
-- The reads ran the visibility rule once per row: every task passed private.can_see_task (a few lookups
-- each, and for a manager a walk down the whole chain, private.below). With 443 tasks and a dozen people
-- reading at once, the main page crossed the database's 8-second limit and showed "This page didn't load".
-- Now each read works out who sees what once, for all tasks (private.visible_tasks), and runs as definer
-- with that set as its filter, so the rules hold exactly as before: supabase/tests/rls.sql checks the set
-- against can_see_task and is_task_member for every kind of person, task by task.
--
-- From design/perf (the scale work of 24 Oct). The bell, the chat, the deadlines dashboard and the KPI
-- page get the same treatment in a later migration; they are left alone here so this one can go live now.
--
-- Copied from their newest versions (a later change to any of them must be carried over here):
--   public.task_list      20261018122733_timebudget.sql
--   public.team_overview  20261018142833_team_below.sql
--   public.people         20261017093758_main_page.sql
-- private.visible_tasks is private.can_see_task (20261023173601_history_extend_alerts.sql) and
-- private.is_task_member (20261017093758_main_page.sql) for every task at once: change them together.

-- Who sees which task, all at once ------------------------------------------------------------------

-- The tasks the caller can see (private.can_see_task) and, for each, whether they are in its chat
-- (member: private.is_task_member). Nothing for someone deactivated or signed out. Top Management sees
-- every task, the bin included; anyone else the tasks they gave, and outside the bin the tasks they are
-- on; a manager also the tasks, not private and not in the bin, that someone below them is on.
create function private.visible_tasks() returns table (id uuid, member boolean)
language plpgsql stable set search_path = '' set plan_cache_mode = force_custom_plan as $$
declare
  v_me uuid := (select auth.uid());
  v_role text := (select private.my_role());
  v_team uuid[];
begin
  if v_role is null then
    return;
  end if;
  if v_role = 'manager' then
    v_team := private.below(v_me);
  end if;
  return query
    select t.id, t.created_by = v_me
      or (t.deleted_at is null and t.id in (select a.task_id from public.task_assignees a where a.user_id = v_me))
    from public.tasks t
    where v_role = 'top_management' or t.created_by = v_me
      or (t.deleted_at is null and (
        t.id in (select a.task_id from public.task_assignees a where a.user_id = v_me)
        or (v_role = 'manager' and not t.private
          and t.id in (select a.task_id from public.task_assignees a where a.user_id = any (v_team)))));
end $$;

-- The task list -------------------------------------------------------------------------------------

-- As before: every task you can see (or your bin), newest first, at most 500, with its people and their
-- plans and time, your star, your unread chat count (never for a binned task: the bell's rule), the
-- latest message, the checklist (members only), its progress and the time logged.
create or replace function public.task_list(p_bin boolean default false)
returns table (
  id uuid, title text, description text, priority text, status text, start_date date, due_date date,
  tags text[], private boolean, created_at timestamptz, completed_at timestamptz, deleted_at timestamptz,
  update_asked_at timestamptz, created_by jsonb, assignees jsonb, starred boolean, unread int, latest jsonb,
  checklist jsonb, progress jsonb, logged jsonb
)
language sql stable security definer set search_path = '' as $$
  with t as materialized (
    select t.*, v.member from public.tasks t join private.visible_tasks() v on v.id = t.id
    where (t.deleted_at is not null) = coalesce(p_bin, false)
    order by t.created_at desc
    limit 500 -- ponytail: no paging yet; add it when a person can see more than 500 tasks
  )
  select t.id, t.title, t.description, t.priority, t.status, t.start_date, t.due_date, t.tags, t.private,
    t.created_at, t.completed_at, t.deleted_at, t.update_asked_at,
    (select jsonb_build_object('id', p.id, 'full_name', p.full_name, 'avatar_path', p.avatar_path)
     from public.profiles p where p.id = t.created_by),
    coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'full_name', p.full_name, 'avatar_path', p.avatar_path,
        'acknowledged_at', a.acknowledged_at, 'planned_min', a.planned_min,
        'spent_min', coalesce((select sum(e.minutes) from public.time_entries e
          where e.task_id = t.id and e.user_id = a.user_id), 0)) order by a.created_at)
      from public.task_assignees a join public.profiles p on p.id = a.user_id
      where a.task_id = t.id), '[]'),
    exists (select 1 from public.task_stars s where s.task_id = t.id and s.user_id = (select auth.uid())),
    coalesce((
      select sum(n.count)::int from public.notifications n
      where n.task_id = t.id and n.user_id = (select auth.uid()) and n.kind = 'message' and n.read_at is null
        and t.deleted_at is null), 0),
    -- The chat's latest line: the people on the task, and the owner (20261024110016_owner_powers.sql).
    case when t.member or (select private.is_owner()) then
      (select jsonb_build_object('sender', split_part(p.full_name, ' ', 1), 'body', left(m.body, 140), 'at', m.created_at,
         'voice', exists (select 1 from public.attachments a where a.message_id = m.id and a.duration_ms is not null
           and (private.is_task_member(a.task_id) or (select private.is_owner()))))
       from public.messages m join public.profiles p on p.id = m.sender_id
       where m.task_id = t.id and m.kind = 'text' and m.deleted_at is null
       order by m.created_at desc limit 1)
    end,
    coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'note', c.note, 'due_date', c.due_date,
        'done', c.done_at is not null,
        'assignee', case when p.id is not null
          then jsonb_build_object('id', p.id, 'full_name', p.full_name, 'avatar_path', p.avatar_path) end)
        order by c.created_at)
      from public.checklist_items c left join public.profiles p on p.id = c.assignee_id
      where c.task_id = t.id and (t.member or (select private.is_owner()))), '[]'),
    (select jsonb_build_object('done', count(c.done_at), 'total', count(*)) from public.checklist_items c where c.task_id = t.id),
    (select jsonb_build_object('total_min', coalesce(sum(e.minutes), 0),
       'mine_min', coalesce(sum(e.minutes) filter (where e.user_id = (select auth.uid())), 0),
       'running_since', min(e.started_at) filter (where e.user_id = (select auth.uid()) and e.minutes is null))
     from public.time_entries e where e.task_id = t.id)
  from t
  order by t.created_at desc
$$;

-- The team overview ---------------------------------------------------------------------------------

-- As before: a card for each person you oversee (everyone active but you for Top Management, everyone
-- below a manager), counted over the tasks you can see, never the bin. Only the cards' people are
-- counted, rather than everyone, then cut down to them.
create or replace function public.team_overview()
returns table (
  id uuid, full_name text, avatar_path text, role text, manager_id uuid, away_until date,
  open_assigned int, in_review int, done_7d int, overdue int, minutes_7d int, running boolean,
  planned_open_min int, spent_open_min int
)
language sql stable security definer set search_path = '' as $$
  with today as (
    select (now() at time zone 'Asia/Kolkata')::date as d
  ), cards as materialized (
    select p.id, p.full_name, p.avatar_path, p.role, p.manager_id, p.away_until
    from public.profiles p
    where p.deactivated_at is null and p.id <> (select auth.uid())
      and case (select private.my_role())
        when 'top_management' then true
        when 'manager' then p.id in (select unnest(private.below((select auth.uid())))) -- once, not per person
        else false
      end
  ), seen as materialized (
    select v.id from private.visible_tasks() v
  ), work as (
    -- From the cards' people to their tasks, and only then to whether you see each task.
    select a.user_id,
      count(*) filter (where t.status <> 'done') as open_assigned,
      count(*) filter (where t.status = 'in_review') as in_review,
      count(*) filter (where t.status = 'done' and (t.completed_at at time zone 'Asia/Kolkata')::date >= today.d - 6) as done_7d,
      count(*) filter (where t.status <> 'done' and t.due_date < today.d) as overdue,
      sum(a.planned_min) filter (where t.status <> 'done') as planned_open_min,
      -- their minutes on a task, looked up only where they count: open, with a plan
      sum(case when t.status <> 'done' and a.planned_min is not null then (select sum(e.minutes) from public.time_entries e
        where e.task_id = a.task_id and e.user_id = a.user_id) end) as spent_open_min
    from cards c
    join public.task_assignees a on a.user_id = c.id
    join public.tasks t on t.id = a.task_id
    join seen v on v.id = t.id
    cross join today
    where t.deleted_at is null
    group by a.user_id
  ), logged as (
    select e.user_id,
      sum(coalesce(e.minutes, least(greatest(round(extract(epoch from now() - e.started_at) / 60), 1), 1440)))
        filter (where (e.started_at at time zone 'Asia/Kolkata')::date >= today.d - 6) as minutes_7d,
      bool_or(e.minutes is null) as running
    from cards c
    join public.time_entries e on e.user_id = c.id
    join public.tasks t on t.id = e.task_id
    join seen v on v.id = t.id
    cross join today
    -- only what either figure reads: the last 7 days, and timers running
    where t.deleted_at is null and ((e.started_at at time zone 'Asia/Kolkata')::date >= today.d - 6 or e.minutes is null)
    group by e.user_id
  )
  select p.id, p.full_name, p.avatar_path, p.role, p.manager_id, p.away_until,
    coalesce(w.open_assigned, 0)::int, coalesce(w.in_review, 0)::int, coalesce(w.done_7d, 0)::int,
    coalesce(w.overdue, 0)::int, coalesce(l.minutes_7d, 0)::int, coalesce(l.running, false),
    coalesce(w.planned_open_min, 0)::int, coalesce(w.spent_open_min, 0)::int
  from cards p
  left join work w on w.user_id = p.id
  left join logged l on l.user_id = p.id
  order by p.full_name
$$;

-- People and their workload ----------------------------------------------------------------------------

-- As before: everyone (nobody for someone deactivated), with their open, created and late work counted
-- over the tasks you can see, never the bin. assignable_people reads it and keeps its own filter.
create or replace function public.people()
returns table (
  id uuid, full_name text, email text, role text, manager_id uuid, avatar_path text, away_until date,
  joined_at timestamptz, deactivated_at timestamptz, open_assigned int, open_created int, late int
)
language sql stable security definer set search_path = '' as $$
  with open_work as materialized (
    select t.id, t.created_by, t.due_date from public.tasks t join private.visible_tasks() v on v.id = t.id
    where t.status <> 'done' and t.deleted_at is null
  ), assigned as (
    select a.user_id, count(*) as open_assigned,
      count(*) filter (where o.due_date < (now() at time zone 'Asia/Kolkata')::date) as late
    from public.task_assignees a join open_work o on o.id = a.task_id
    group by a.user_id
  ), created as (
    select o.created_by, count(*) as open_created from open_work o group by o.created_by
  )
  select p.id, p.full_name, p.email, p.role, p.manager_id, p.avatar_path, p.away_until, p.joined_at, p.deactivated_at,
    coalesce(a.open_assigned, 0)::int, coalesce(c.open_created, 0)::int, coalesce(a.late, 0)::int
  from public.profiles p
  left join assigned a on a.user_id = p.id
  left join created c on c.created_by = p.id
  where (select private.my_role()) is not null
  order by p.full_name
$$;


-- Access ------------------------------------------------------------------------------------------
-- visible_tasks is the reads' own helper: nobody may call it directly.
revoke all on function private.visible_tasks() from public, anon, authenticated;
