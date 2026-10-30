-- Speed, and open work first in the task list (the owner, 27 Oct 2026).
--
-- From design/perf (the scale run of 27 Oct, at 5,000 and 50,000 tasks): the reads that missed their
-- budgets do less work for the same rows (design/perf/same.sql), and the task list keeps open work.
--
-- The task list: open work first
--   It held the newest 500 tasks you could see, so with more than that, older open work fell out of the
--   list while new finished work stayed in. It now holds every open task you can see (or in your bin),
--   then the latest finished ones, newest finished first, up to 500 in all (more open work than that is
--   all there, with no finished work). more_done says finished tasks were left out, for the list to say
--   so. private.task_page picks the tasks first (by index for Top Management), and only those get their
--   rows built.
--
-- Less work, same rows
--   team_overview, person_kpis  private.kept_for_kpi (a lookup each) only for tasks in the bin: it is
--                               false for any other, but ran for every task the caller can't see.
--   team_overview               its work only what a figure counts: open, or finished in the period.
--   team_dashboard              its tasks only what a figure reads: open, finished in the last 8 days, or
--                               with time logged today or a timer on.
--   private.visible_tasks       from your own rows, by index (the tasks you made, are on, or your team is
--                               on), not every task. Top Management's as before.
--   assignable_people           its rule (private.can_assign) worked out once, not once a person.
--   Indexes: the IST days the reads already filter on (review decisions, time, finished work), the
--   update asks the list looks up, each person's time on a task, and the latest finished tasks.
--
-- Copied from their newest versions (a later change to any must be carried over here):
--   public.team_overview      20261027100000_qa_fixes_3.sql
--   public.team_dashboard     20261027100000_qa_fixes_3.sql
--   public.person_kpis        20261027120000_leave_owner.sql
--   public.task_list          20261027120000_leave_owner.sql
--   private.visible_tasks     20261024121500_fast_task_list.sql
--   public.assignable_people  20261017080754_new_task.sql, with private.can_assign's rule
--                             (20261024110016_owner_powers.sql): change them together.

-- Indexes ---------------------------------------------------------------------------------------------
-- The reads filter on these exact IST-day expressions (timezone(text, timestamptz) is immutable), so the
-- indexes match them as written.
create index task_events_review_day on private.task_events (((created_at at time zone 'Asia/Kolkata')::date))
  where kind in ('approved', 'returned', 'reopened');
create index task_events_update_asked on private.task_events (actor_id, task_id) where kind = 'update_asked';
create index time_entries_day on public.time_entries (((started_at at time zone 'Asia/Kolkata')::date));
create index time_entries_task_user on public.time_entries (task_id, user_id);
create index tasks_done_day on public.tasks (((completed_at at time zone 'Asia/Kolkata')::date)) where status = 'done';
-- The list's latest finished tasks, for Top Management (private.task_page).
create index tasks_done_latest on public.tasks (completed_at desc nulls last, id) where status = 'done';

-- Who sees which task ---------------------------------------------------------------------------------

-- As before (private.can_see_task and private.is_task_member for every task at once: change them
-- together), found from your own rows: the tasks you made, are on, or (a manager) your team is on, by
-- index, then the same rule. Top Management sees every task, as before.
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
    )
    select t.id, t.created_by = v_me
      or (t.deleted_at is null and t.id in (select a.task_id from public.task_assignees a where a.user_id = v_me))
    from cand c join public.tasks t on t.id = c.id
    where t.created_by = v_me
      or (t.deleted_at is null and (
        t.id in (select a.task_id from public.task_assignees a where a.user_id = v_me)
        or (v_role = 'manager' and not t.private
          and t.id in (select a.task_id from public.task_assignees a where a.user_id = any (v_team)))));
end $$;

-- The task list ---------------------------------------------------------------------------------------

-- The list's tasks: every open task you can see (or in your bin, p_bin), then the latest finished ones,
-- up to p_cap in all, each with whether you are in its chat (member, as private.visible_tasks has it).
-- more: finished tasks were left out.
create function private.task_page(p_bin boolean, p_cap int) returns table (id uuid, member boolean, more boolean)
language plpgsql stable set search_path = '' set plan_cache_mode = force_custom_plan rows 500 as $$
declare
  v_me uuid := (select auth.uid());
  v_all boolean := coalesce((select private.my_role()) = 'top_management', false); -- every task, the bin too
  v_bin boolean := coalesce(p_bin, false);
  v_ids uuid[]; -- an array, so the planner sees how few they are and fetches them by id
  v_open uuid[];
  v_done uuid[];
  v_room int;
begin
  if not v_all then
    v_ids := array(select v.id from private.visible_tasks() v);
  end if;
  -- ponytail: every open task, however many (the cap holds back only finished ones); page the list when
  -- someone can see thousands of open tasks.
  v_open := array(select t.id from public.tasks t
    where (v_all or t.id = any (v_ids)) and (t.deleted_at is not null) = v_bin and t.status <> 'done');
  v_room := greatest(p_cap - cardinality(v_open), 0);
  -- One more than there is room for, to know whether any were left out.
  v_done := array(select t.id from public.tasks t
    where (v_all or t.id = any (v_ids)) and (t.deleted_at is not null) = v_bin and t.status = 'done'
    order by t.completed_at desc nulls last, t.id
    limit v_room + 1);
  return query
    select t.id, t.created_by = v_me
        or (t.deleted_at is null and exists (select 1 from public.task_assignees a where a.task_id = t.id and a.user_id = v_me)),
      cardinality(v_done) > v_room
    from public.tasks t
    where t.id = any (v_open || v_done[1:v_room]);
end $$;

-- As before, for the tasks private.task_page picks (open work first, 500 at most unless there is more
-- open work), and more_done: older finished tasks were left out. The row gains a column, so the
-- function is made again.
drop function public.task_list(boolean);
create function public.task_list(p_bin boolean default false)
returns table (
  id uuid, title text, description text, priority text, status text, start_date date, due_date date,
  tags text[], private boolean, created_at timestamptz, completed_at timestamptz, deleted_at timestamptz,
  update_asked_at timestamptz, created_by jsonb, assignees jsonb, starred boolean, unread int, latest jsonb,
  asked_by_me boolean, checklist jsonb, progress jsonb, logged jsonb, more_done boolean
)
language sql stable security definer set search_path = '' as $$
  with t as materialized (
    select t.*, v.member, v.more from private.task_page(p_bin, 500) v join public.tasks t on t.id = v.id
  )
  select t.id, t.title, t.description, t.priority, t.status, t.start_date, t.due_date, t.tags, t.private,
    t.created_at, t.completed_at, t.deleted_at, t.update_asked_at,
    (select jsonb_build_object('id', p.id, 'full_name', p.full_name, 'avatar_path', p.avatar_path, 'away_until', p.away_until)
     from public.profiles p where p.id = t.created_by),
    coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'full_name', p.full_name, 'avatar_path', p.avatar_path,
        'away_until', p.away_until, 'acknowledged_at', a.acknowledged_at, 'planned_min', a.planned_min,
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
    -- You asked for an update on this task, so you read its chat and its files (H010 above). The
    -- visibility half of private.asked_for_update is already done: every row here comes from
    -- private.task_page, which takes only what you can see. Asking the whole rule per task would put
    -- private.can_see_task back in the per-row path this read was written to get out of.
    exists (select 1 from private.task_events e
      where e.task_id = t.id and e.kind = 'update_asked' and e.actor_id = (select auth.uid())),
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
     from public.time_entries e where e.task_id = t.id),
    t.more
  from t
  order by t.created_at desc
$$;

-- The numbers ---------------------------------------------------------------------------------------

-- As before. Its work is only what a figure counts (open, or finished in the period), and
-- private.kept_for_kpi runs only for tasks in the bin (it is false for any other).
create or replace function public.team_overview(p_from date default null, p_to date default null)
returns table (
  id uuid, full_name text, avatar_path text, role text, manager_id uuid, away_until date, joined_at timestamptz,
  open_assigned int, in_review int, done_7d int, overdue int, minutes_7d int, running boolean,
  planned_open_min int, spent_open_min int
)
language sql stable security definer set search_path = '' as $$
  with bounds as (
    select x.d, coalesce(p_to, x.d) as hi from (select (now() at time zone 'Asia/Kolkata')::date as d) x
  ), today as (
    select b.d, b.hi, coalesce(p_from, b.hi - 6) as lo from bounds b
  ), cards as materialized (
    select p.id, p.full_name, p.avatar_path, p.role, p.manager_id, p.away_until, p.joined_at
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
      count(*) filter (where t.deleted_at is null and t.status <> 'done') as open_assigned,
      count(*) filter (where t.deleted_at is null and t.status = 'in_review') as in_review,
      -- finished after it was given to them (lib/kpi.ts finishedBetween)
      count(*) filter (where t.status = 'done' and t.completed_at > a.created_at
        and (t.completed_at at time zone 'Asia/Kolkata')::date between today.lo and today.hi) as done_7d,
      count(*) filter (where t.deleted_at is null and t.status <> 'done' and t.due_date < today.d) as overdue,
      sum(a.planned_min) filter (where t.deleted_at is null and t.status <> 'done') as planned_open_min,
      -- their minutes on a task, looked up only where they count: open, with a plan
      sum(case when t.deleted_at is null and t.status <> 'done' and a.planned_min is not null then (select sum(e.minutes) from public.time_entries e
        where e.task_id = a.task_id and e.user_id = a.user_id) end) as spent_open_min
    from cards c
    join public.task_assignees a on a.user_id = c.id
    join public.tasks t on t.id = a.task_id
    left join seen v on v.id = t.id
    cross join today
    -- Work you see, and finished work in the bin (it still counts: done work can't be deleted away);
    -- given by someone else, as their KPI page counts it; open, or finished in the period.
    where ((t.deleted_at is null and v.id is not null) or (t.deleted_at is not null and private.kept_for_kpi(t.id)))
      and t.created_by <> a.user_id
      and (t.status <> 'done' or (t.completed_at at time zone 'Asia/Kolkata')::date between today.lo and today.hi)
    group by a.user_id
  ), logged as (
    select e.user_id,
      -- Finished time only: a timer still running is in running, never in the hours.
      sum(e.minutes) filter (where (e.started_at at time zone 'Asia/Kolkata')::date between today.lo and today.hi)
        as minutes_7d,
      bool_or(e.minutes is null and t.deleted_at is null) as running
    from cards c
    join public.time_entries e on e.user_id = c.id
    join public.tasks t on t.id = e.task_id
    left join seen v on v.id = t.id
    cross join today
    -- only what either figure reads: the period, and timers running; hours on finished work in the bin count
    where ((t.deleted_at is null and v.id is not null) or (t.deleted_at is not null and private.kept_for_kpi(t.id)))
      and ((e.started_at at time zone 'Asia/Kolkata')::date between today.lo and today.hi or e.minutes is null)
    group by e.user_id
  )
  select p.id, p.full_name, p.avatar_path, p.role, p.manager_id, p.away_until, p.joined_at,
    coalesce(w.open_assigned, 0)::int, coalesce(w.in_review, 0)::int, coalesce(w.done_7d, 0)::int,
    coalesce(w.overdue, 0)::int, coalesce(l.minutes_7d, 0)::int, coalesce(l.running, false),
    coalesce(w.planned_open_min, 0)::int, coalesce(w.spent_open_min, 0)::int
  from cards p
  left join work w on w.user_id = p.id
  left join logged l on l.user_id = p.id
  order by p.full_name
$$;

-- As before, and private.kept_for_kpi runs only for tasks in the bin, not for every task you can't see.
create or replace function public.person_kpis(p_person uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' set plan_cache_mode = force_custom_plan as $$
declare
  v_me uuid := (select auth.uid());
  v_role text := (select private.my_role());
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_since date;
begin
  if v_role is null
     or not (v_role = 'top_management' or (v_role = 'manager' and p_person = any (private.below(v_me))))
     or not exists (select 1 from public.profiles where id = p_person) then
    raise exception using errcode = '42501', message = 'You can see the numbers of the people below you.';
  end if;
  if p_from is null or p_to is null or p_from > p_to or p_to > v_today or p_from < (p_to - interval '2 years')::date then
    raise exception using errcode = '22023', message = 'Choose a period of up to 2 years that ends today or earlier.';
  end if;
  v_since := least(p_from, date_trunc('week', p_to::timestamp)::date - 77);

  return (
    with seen as materialized (
      select v.id from private.visible_tasks() v
    ), mine as materialized (
      -- ponytail: at most 500 assignments (open first, then the latest finished); page the history
      -- when one person has more than that in two years.
      select t.id, t.title, t.priority, t.status, t.private, t.created_by, t.created_at, t.due_date, t.completed_at,
        t.deleted_at, a.created_at as assigned_at, a.acknowledged_at, a.planned_min
      from public.task_assignees a join public.tasks t on t.id = a.task_id
      where a.user_id = p_person and (t.deleted_at is null or private.kept_for_kpi(t.id))
        and (t.status <> 'done' or ((t.completed_at at time zone 'Asia/Kolkata')::date >= v_since
          and (a.created_at at time zone 'Asia/Kolkata')::date <= p_to))
        and (t.id in (select id from seen) or (t.deleted_at is not null and private.kept_for_kpi(t.id)))
      order by t.status = 'done', coalesce(t.completed_at, a.created_at) desc
      limit 500
    ), given as materialized (
      select t.id, t.title, t.priority, t.status, t.private, t.created_by, t.created_at, t.due_date, t.completed_at,
        t.deleted_at
      from public.tasks t
      where t.created_by = p_person and (t.deleted_at is null or private.kept_for_kpi(t.id))
        and exists (select 1 from public.task_assignees a where a.task_id = t.id and a.user_id <> p_person)
        and (t.status <> 'done' or ((t.completed_at at time zone 'Asia/Kolkata')::date >= p_from
          and (t.created_at at time zone 'Asia/Kolkata')::date <= p_to))
        and (t.id in (select id from seen) or (t.deleted_at is not null and private.kept_for_kpi(t.id)))
      order by t.status = 'done', coalesce(t.completed_at, t.created_at) desc
      limit 500
    ), events as materialized (
      select e.task_id, e.created_at, e.id, e.actor_id, e.kind,
        jsonb_strip_nulls(jsonb_build_object('kind', e.kind, 'at', e.created_at, 'actor_id', e.actor_id,
          'old_due', e.old_due, 'new_due', e.new_due,
          'reason', case when e.kind in ('returned', 'reopened', 'due')
            then (select m.body from public.messages m where m.id = e.reason_id and m.deleted_at is null) end)) as j
      from private.task_events e
      where e.task_id in (select id from mine union select id from given)
    ), ev_lists as (
      -- Each task's history as one list, found by task id, rather than looked for among all of them per task.
      select jsonb_object_agg(l.task_id::text, l.list) as m from (
        select ev.task_id, jsonb_agg(ev.j order by ev.created_at, ev.id) as list from events ev group by ev.task_id) l
    ), reviews as (
      -- Every reviewer's decisions in the period, company-wide (the bin left out), for the baseline only.
      select e.actor_id as id,
        count(*) filter (where e.kind in ('approved', 'returned')) as decided,
        count(*) filter (where e.kind in ('returned', 'reopened')) as sent_back
      from private.task_events e join public.tasks t on t.id = e.task_id
      where e.kind in ('approved', 'returned', 'reopened') and e.actor_id is not null and (t.deleted_at is null or private.kept_for_kpi(t.id))
        and (e.created_at at time zone 'Asia/Kolkata')::date between p_from and p_to
      group by e.actor_id
    ), baseline as (
      -- Only from 5 or more reviewers: with fewer, a chosen period would give away one person's own rate.
      select case when count(*) >= 5 then percentile_cont(0.5) within group (order by r.sent_back::float8 / r.decided) end as v
      from reviews r where r.decided >= 5
    ), named as (
      select created_by as id from mine
      union select actor_id from events where actor_id is not null
      union select a.user_id from public.task_assignees a where a.task_id in (select id from given)
    ), seen_reviews as (
      -- The decisions of the people named, counted only on tasks the caller can see and someone else is
      -- on, for their flag: as the dashboard counts it (team_dashboard), so a flag never rests on
      -- hidden work.
      select e.actor_id as id,
        count(*) filter (where e.kind in ('approved', 'returned')) as decided,
        count(*) filter (where e.kind in ('returned', 'reopened')) as sent_back
      from private.task_events e join public.tasks t on t.id = e.task_id
      where e.kind in ('approved', 'returned', 'reopened') and e.actor_id in (select id from named) and (t.deleted_at is null or private.kept_for_kpi(t.id))
        and (e.created_at at time zone 'Asia/Kolkata')::date between p_from and p_to
        and exists (select 1 from public.task_assignees a where a.task_id = t.id and a.user_id <> e.actor_id)
        and (t.id in (select id from seen) or (t.deleted_at is not null and private.kept_for_kpi(t.id)))
      group by e.actor_id
    ), seen_time as materialized (
      select e.task_id from public.time_entries e join public.tasks t on t.id = e.task_id
      where e.user_id = p_person and e.minutes is not null
        and (e.started_at at time zone 'Asia/Kolkata')::date between v_since and p_to
        -- one rule on the pair, so kept_for_kpi never becomes a filter on every task in the bin
        and ((t.deleted_at is null and e.task_id in (select id from seen))
          or (t.deleted_at is not null and private.kept_for_kpi(e.task_id)))
      group by e.task_id
    )
    select jsonb_build_object(
      'period', jsonb_build_object('from', p_from, 'to', p_to, 'since', v_since, 'today', v_today),
      'person', (
        select jsonb_build_object('id', p.id, 'full_name', p.full_name, 'avatar_path', p.avatar_path, 'role', p.role,
          'layer', (select l.name from public.levels l where l.id = p.level_id),
          'manager', (select jsonb_build_object('id', b.id, 'full_name', b.full_name) from public.profiles b where b.id = p.manager_id),
          'departments', coalesce((
            select jsonb_agg(jsonb_build_object('name', d.name, 'is_lead', dm.is_lead) order by d.name)
            from public.department_members dm join public.departments d on d.id = dm.department_id
            where dm.user_id = p.id), '[]'),
          'joined_at', p.joined_at, 'created_at', p.created_at, 'deactivated_at', p.deactivated_at,
          'away_until', p.away_until)
        from public.profiles p where p.id = p_person),
      'tasks', coalesce((
        select jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title, 'priority', x.priority, 'status', x.status,
          'private', x.private, 'created_by', x.created_by, 'created_at', x.created_at, 'due_date', x.due_date,
          'completed_at', x.completed_at, 'deleted_at', x.deleted_at, 'assigned_at', x.assigned_at, 'acknowledged_at', x.acknowledged_at,
          'planned_min', x.planned_min,
          -- ponytail: who is on it now, not who was on each day; keep assignment history if that matters
          'solo', not exists (select 1 from public.task_assignees o where o.task_id = x.id and o.user_id <> p_person),
          'minutes', (select coalesce(sum(te.minutes), 0) from public.time_entries te
            where te.task_id = x.id and te.user_id = p_person),
          'events', coalesce((select l.m -> x.id::text from ev_lists l), '[]'),
          'msgs', coalesce((select jsonb_agg(jsonb_build_object('at', m.created_at, 'reply', m.reply_to_id is not null)
              order by m.created_at)
            from public.messages m
            where m.task_id = x.id and m.sender_id = p_person and m.kind = 'text' and m.deleted_at is null), '[]')))
        from mine x), '[]'),
      'given', coalesce((
        select jsonb_agg(jsonb_build_object('id', g.id, 'title', g.title, 'priority', g.priority, 'status', g.status,
          'private', g.private, 'created_by', g.created_by, 'created_at', g.created_at, 'due_date', g.due_date,
          'completed_at', g.completed_at, 'deleted_at', g.deleted_at,
          'assignees', (select jsonb_agg(jsonb_build_object('id', a.user_id, 'assigned_at', a.created_at,
              'acknowledged_at', a.acknowledged_at, 'planned_min', a.planned_min) order by a.created_at)
            from public.task_assignees a where a.task_id = g.id),
          'events', coalesce((select l.m -> g.id::text from ev_lists l), '[]'),
          'msgs', coalesce((select jsonb_agg(jsonb_build_object('at', m.created_at, 'reply', m.reply_to_id is not null)
              order by m.created_at)
            from public.messages m
            where m.task_id = g.id and m.sender_id = p_person and m.kind = 'text' and m.deleted_at is null), '[]')))
        from given g), '[]'),
      'time', coalesce((
        select jsonb_agg(jsonb_build_object('day', d.day, 'minutes', d.minutes) order by d.day)
        from (
          select (e.started_at at time zone 'Asia/Kolkata')::date as day, sum(e.minutes)::int as minutes
          from public.time_entries e
          where e.user_id = p_person and e.minutes is not null and e.task_id in (select task_id from seen_time)
            and (e.started_at at time zone 'Asia/Kolkata')::date between v_since and p_to
          group by 1) d), '[]'),
      'leave', coalesce((
        -- self: they set it themselves; set: the day it was set. Such a stretch excuses a task's late days only
        -- if it was set by the task's due date (lib/kpi.ts): marking yourself away once late changes nothing.
        select jsonb_agg(jsonb_build_object('from', l.from_day, 'until', l.until_day, 'self', coalesce(l.set_by = l.user_id, true),
            'set', (l.set_at at time zone 'Asia/Kolkata')::date) order by l.from_day)
        from private.leave_periods l where l.user_id = p_person), '[]'),
      'people', coalesce((
        select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id', p.id, 'full_name', p.full_name,
            'avatar_path', p.avatar_path,
            -- Only whether a reviewer who sent this person's work back is flagged (#25), worked out here:
            -- their own counts are theirs, so they never leave the database.
            'flagged', (select true from seen_reviews r cross join baseline b
              where r.id = p.id and b.v is not null and r.decided >= 10 and r.sent_back >= 5
                and r.sent_back::float8 / r.decided >= 2 * b.v
                and exists (
                  select 1 from events ev join mine x on x.id = ev.task_id
                  where ev.actor_id = p.id and ev.kind in ('returned', 'reopened') and ev.created_at >= x.assigned_at))))
          order by p.full_name)
        from public.profiles p where p.id in (select id from named)), '[]'),
      'reviews_baseline', (select v from baseline)
    )
  );
end $$;

-- As before, with only the tasks its figures read: open work, work finished in the last 8 days (Finished
-- counts 7 IST days), and work with time logged today or a timer on.
create or replace function public.team_dashboard() returns jsonb
language plpgsql stable security definer set search_path = '' set plan_cache_mode = force_custom_plan as $$
declare
  me uuid := (select auth.uid());
  v_role text := (select private.my_role());
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_owner boolean := (select private.is_owner()); -- reads every chat, so the cards' latest line too
  v_team uuid[];
begin
  if v_role is distinct from 'top_management' and v_role is distinct from 'manager' then
    raise exception using errcode = '42501', message = 'The dashboard is for managers and Top Management.';
  end if;
  v_team := case when v_role = 'top_management'
    then array(select id from public.profiles where deactivated_at is null and id <> me)
    else array(select p.id from unnest(private.below(me)) b (id) join public.profiles p using (id) where p.deactivated_at is null)
  end;
  return (
    with seen as materialized (
      select v.id, v.member from private.visible_tasks() v
    ), team_tasks as materialized (
      select t.id, t.title, t.priority, t.status, t.due_date, t.created_by, t.created_at, t.completed_at, t.update_asked_at
      from public.tasks t
      where t.deleted_at is null
        and (t.status <> 'done' or t.completed_at >= now() - interval '8 days'
          or exists (select 1 from public.time_entries e where e.task_id = t.id
            and (e.minutes is null or (e.started_at at time zone 'Asia/Kolkata')::date = v_today)))
        and (t.created_by = me or exists (select 1 from public.task_assignees a where a.task_id = t.id and a.user_id = any (v_team)))
    ), scope as materialized (
      select tt.*, s.member from team_tasks tt join seen s on s.id = tt.id
    ), open_work as (
      select * from scope where status <> 'done'
    ), on_runway as (
      -- Its column: 0 overdue, 1 today, 2 tomorrow, 3 in 2 days, 4 in 3–7 days (lib/dashboard.ts column()).
      select o.*, case when o.due_date < v_today then 0 when o.due_date = v_today then 1
        when o.due_date = v_today + 1 then 2 when o.due_date = v_today + 2 then 3 else 4 end as col
      from open_work o where o.due_date <= v_today + 7
    ), runway as (
      -- At most 40 a column, so a pile in one (a flood of overdue work) can't push the others off.
      -- Tasks alike in date, priority and title (one task given to several people apart) by id, so
      -- which of them make the 40, and in what order, stays put between refreshes.
      select * from (
        select r.*, row_number() over (partition by r.col
          order by r.due_date,
            case r.priority when 'critical' then 0 when 'high' then 1 when 'medium' then 2 else 3 end,
            r.title, r.id) as n
        from on_runway r) x
      where n <= 40
    ), logged as (
      -- The team's time and yours, on the same tasks as every other figure here.
      select e.minutes, e.started_at from public.time_entries e
      where e.task_id in (select id from scope) and e.user_id = any (v_team || me)
        and (e.minutes is null or (e.started_at at time zone 'Asia/Kolkata')::date = v_today)
    ), reviews as (
      select e.actor_id as id,
        count(*) filter (where e.kind in ('approved', 'returned')) as decided,
        count(*) filter (where e.kind in ('returned', 'reopened')) as sent_back
      from private.task_events e join public.tasks t on t.id = e.task_id
      where e.kind in ('approved', 'returned', 'reopened') and e.actor_id is not null and (t.deleted_at is null or private.has_work(t.id))
        and (e.created_at at time zone 'Asia/Kolkata')::date between v_today - 89 and v_today
      group by e.actor_id
    ), team_reviews as (
      -- The team's own decisions, counted only on tasks the caller can see and someone else is on, as
      -- the KPI page counts them (person_kpis; lib/kpi.ts #25): a flag never rests on hidden work.
      select e.actor_id as id,
        count(*) filter (where e.kind in ('approved', 'returned')) as decided,
        count(*) filter (where e.kind in ('returned', 'reopened')) as sent_back
      from private.task_events e join public.tasks t on t.id = e.task_id
      where e.kind in ('approved', 'returned', 'reopened') and e.actor_id = any (v_team) and (t.deleted_at is null or private.has_work(t.id))
        and (e.created_at at time zone 'Asia/Kolkata')::date between v_today - 89 and v_today
        and exists (select 1 from public.task_assignees a where a.task_id = t.id and a.user_id <> e.actor_id)
        and t.id in (select id from seen)
      group by e.actor_id
    ), typical as (
      -- Only from 5 or more reviewers: fewer, and the "typical" rate would be one person's own.
      select case when count(*) >= 5 then percentile_cont(0.5) within group (order by r.sent_back::float8 / r.decided) end as rate
      from reviews r where r.decided >= 5
    )
    select jsonb_build_object(
      'today', v_today,
      'counts', jsonb_build_object(
        'overdue', (select count(*) from open_work where due_date < v_today),
        'in_review', (select count(*) from open_work where status = 'in_review'),
        'finished_7d', (select count(*) from scope
          where status = 'done' and (completed_at at time zone 'Asia/Kolkata')::date >= v_today - 6),
        'minutes_today', (select coalesce(sum(coalesce(minutes,
            least(greatest(round(extract(epoch from now() - started_at) / 60), 1), 1440))), 0)::int
          from logged where (started_at at time zone 'Asia/Kolkata')::date = v_today),
        'running_now', (select count(*) from logged where minutes is null),
        'open_no_due', (select count(*) from open_work where due_date is null),
        'due_later', (select count(*) from open_work where due_date > v_today + 7),
        'columns', (select jsonb_agg((select count(*) from on_runway where col = i) order by i) from generate_series(0, 4) i)),
      'runway', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', r.id, 'title', r.title, 'priority', r.priority, 'status', r.status, 'due_date', r.due_date,
          'first_due', coalesce((select e.old_due from private.task_events e
            where e.task_id = r.id and e.kind = 'due' and e.old_due is not null order by e.created_at, e.id limit 1), r.due_date),
          'mine', r.created_by = me,
          'update_asked_at', r.update_asked_at,
          'handed_in_at', case when r.status = 'in_review' then (select max(e.created_at) from private.task_events e
            where e.task_id = r.id and e.kind = 'submitted') end,
          'created_at', r.created_at,
          'created_by', (select jsonb_build_object('id', p.id, 'full_name', p.full_name, 'avatar_path', p.avatar_path)
            from public.profiles p where p.id = r.created_by),
          'assignees', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'full_name', p.full_name,
              'avatar_path', p.avatar_path, 'acknowledged_at', a.acknowledged_at) order by a.created_at)
            from public.task_assignees a join public.profiles p on p.id = a.user_id where a.task_id = r.id), '[]'),
          'last_event', (select jsonb_build_object('kind', e.kind, 'at', e.created_at,
              'actor', split_part(p.full_name, ' ', 1), 'new_due', e.new_due)
            from private.task_events e left join public.profiles p on p.id = e.actor_id
            where e.task_id = r.id order by e.created_at desc, e.id desc limit 1),
          -- The chat's latest line: the people on the task, and the owner (the owner, 26 Oct), who reads
          -- every chat anyway (20261024110016_owner_powers.sql). Anyone else learns only who wrote and when.
          'last_message', (select jsonb_build_object('sender', split_part(p.full_name, ' ', 1), 'at', m.created_at,
              'body', case when r.member or v_owner then left(m.body, 140) end,
              'voice', (r.member or v_owner) -- a voice note is chat too
                and exists (select 1 from public.attachments f where f.message_id = m.id and f.duration_ms is not null))
            from public.messages m join public.profiles p on p.id = m.sender_id
            where m.task_id = r.id and m.kind = 'text' and m.deleted_at is null
            order by m.created_at desc limit 1)
        ) order by r.col, r.n)
        from runway r), '[]'),
      'review_flags', coalesce((
        select jsonb_agg(jsonb_build_object('person_id', r.id,
            'sent_back_pct', round(100.0 * r.sent_back / r.decided), 'typical_pct', round(100 * ty.rate)) order by r.id)
        from team_reviews r cross join typical ty
        where r.decided >= 10 and r.sent_back >= 5
          and r.sent_back::float8 / r.decided >= 2 * ty.rate), '[]'))
  );
end $$;

-- People ----------------------------------------------------------------------------------------------

-- As before: the people you may give work to (private.can_assign), with their workload, by name. The
-- rule worked out once, not a definer call for each person.
create or replace function public.assignable_people()
returns table (
  id uuid, full_name text, email text, role text, manager_id uuid, avatar_path text, away_until date,
  joined_at timestamptz, deactivated_at timestamptz, open_assigned int, open_created int, late int
)
language sql stable set search_path = '' as $$
  select p.* from public.people() p
  cross join (select (select auth.uid()) as me, (select private.my_role()) as r, (select private.is_owner()) as o) x
  where p.deactivated_at is null
    and (p.id = x.me or x.o or (p.role <> 'top_management' and x.r = 'top_management') or (p.manager_id = x.me and x.r = 'manager'))
  order by p.full_name
$$;

-- Access ----------------------------------------------------------------------------------------------

-- task_page is the list's own helper: nobody may call it directly.
revoke all on function private.task_page(boolean, int) from public, anon, authenticated;
revoke all on function public.task_list(boolean) from public, anon, authenticated;
grant execute on function public.task_list(boolean) to authenticated;

-- The new indexes' expressions need statistics before the planner can count on them.
analyze public.tasks, public.time_entries, private.task_events;
