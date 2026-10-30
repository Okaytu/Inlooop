-- The KPI (appraisal) page of one person, /overview/[id] (Phase 4 of the plan of 23 Oct 2026).
--
--   person_kpis   the facts behind one person's numbers for a period: their tasks with each task's
--                 history, the tasks they gave others, their time by day, the names of everyone in
--                 that history, and one company-wide figure (the typical send-back rate). Every
--                 number on the page is worked out from these in lib/kpi.ts, the one place for the
--                 formulas (checked by design/kpi/kpi-check.ts).
--
-- Who may look: Top Management at anyone; a manager at the people below them (private.below).
-- Nobody else, a manager not at themselves or their own manager, and never anyone deactivated.
-- Only tasks the caller can see count (private.can_see_task), never the bin. Chat text never leaves:
-- each message is only its time and whether it was a reply. The one exception, on purpose, is the
-- reason given for sending work back, reopening it or moving its due date later (the history's
-- reason_id), so an appraisal shows who sent work back and why (D3).
--
-- Security definer: the counts come from chats and time the caller usually isn't part of.
-- Reads private.task_events (20261023173601_history_extend_alerts.sql), private.below
-- (20261018142833_team_below.sql) and private.can_see_task (20261023173601_history_extend_alerts.sql).

-- p_from and p_to are company days (Asia/Kolkata), both included, p_to at the latest today, at most
-- two years apart. The tasks, the given tasks and the time cover the period and also the 12
-- Monday-start weeks ending with the week of p_to (the page's trend), whichever starts earlier:
-- `period.since`. Open work is always there, whenever it was given (the page's "now").
--
-- {
--   period: { from, to, since, today },
--   person: { id, full_name, avatar_path, role, layer, manager {id, full_name} | null,
--             departments [{name, is_lead}], joined_at, created_at, deactivated_at, away_until },
--   tasks:  [ { id, title, priority, status, private, created_by, created_at, due_date, completed_at,
--               assigned_at, acknowledged_at, planned_min, minutes (their finished minutes on it),
--               events [{kind, at, actor_id?, old_due?, new_due?, reason?}]  (the task's whole history),
--               msgs [{at, reply}]  (their own text messages on it, not deleted) } ],
--   given:  [ the same, for tasks they created that someone else is on, without the assignment
--             columns and with assignees [{id, assigned_at, acknowledged_at, planned_min}] ],
--   time:   [ {day, minutes} ]  (their finished minutes by the company day the entry started),
--   people: [ {id, full_name, avatar_path, flagged?: true} ]  (everyone named above; flagged only for
--             someone who sent this person's work back and sends work back far more than other
--             reviewers (#25: 10+ reviews, 5+ sent back, twice the typical rate). No counts: those are
--             the reviewer's own),
--   reviews_baseline: the typical (median) send-back rate, as a fraction, of everyone who decided at
--             least 5 reviews in the period, company-wide; null unless 5 or more people did (fewer, and
--             it would be someone's own rate). One number, no names.
-- }
-- A review is an approval or a send-back (approved, returned); a send-back for the rate is returned
-- or reopened. Null keys are left out of events.
create function public.person_kpis(p_person uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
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
    with mine as materialized (
      -- ponytail: at most 500 assignments (open first, then the latest finished); page the history
      -- when one person has more than that in two years.
      select t.id, t.title, t.priority, t.status, t.private, t.created_by, t.created_at, t.due_date, t.completed_at,
        a.created_at as assigned_at, a.acknowledged_at, a.planned_min
      from public.task_assignees a join public.tasks t on t.id = a.task_id
      where a.user_id = p_person and t.deleted_at is null
        and (t.status <> 'done' or ((t.completed_at at time zone 'Asia/Kolkata')::date >= v_since
          and (a.created_at at time zone 'Asia/Kolkata')::date <= p_to))
        and private.can_see_task(t.id)
      order by t.status = 'done', coalesce(t.completed_at, a.created_at) desc
      limit 500
    ), given as materialized (
      select t.id, t.title, t.priority, t.status, t.private, t.created_by, t.created_at, t.due_date, t.completed_at
      from public.tasks t
      where t.created_by = p_person and t.deleted_at is null
        and exists (select 1 from public.task_assignees a where a.task_id = t.id and a.user_id <> p_person)
        and (t.status <> 'done' or ((t.completed_at at time zone 'Asia/Kolkata')::date >= p_from
          and (t.created_at at time zone 'Asia/Kolkata')::date <= p_to))
        and private.can_see_task(t.id)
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
    ), reviews as (
      -- Every reviewer's decisions in the period, company-wide (the bin left out), for the baseline only.
      select e.actor_id as id,
        count(*) filter (where e.kind in ('approved', 'returned')) as decided,
        count(*) filter (where e.kind in ('returned', 'reopened')) as sent_back
      from private.task_events e join public.tasks t on t.id = e.task_id
      where e.kind in ('approved', 'returned', 'reopened') and e.actor_id is not null and t.deleted_at is null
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
      where e.kind in ('approved', 'returned', 'reopened') and e.actor_id in (select id from named) and t.deleted_at is null
        and (e.created_at at time zone 'Asia/Kolkata')::date between p_from and p_to
        and exists (select 1 from public.task_assignees a where a.task_id = t.id and a.user_id <> e.actor_id)
        and private.can_see_task(t.id)
      group by e.actor_id
    ), seen_time as materialized (
      select e.task_id from public.time_entries e join public.tasks t on t.id = e.task_id
      where e.user_id = p_person and e.minutes is not null and t.deleted_at is null
        and (e.started_at at time zone 'Asia/Kolkata')::date between v_since and p_to
      group by e.task_id
      having private.can_see_task(e.task_id)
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
          'completed_at', x.completed_at, 'assigned_at', x.assigned_at, 'acknowledged_at', x.acknowledged_at,
          'planned_min', x.planned_min,
          'minutes', (select coalesce(sum(te.minutes), 0) from public.time_entries te
            where te.task_id = x.id and te.user_id = p_person),
          'events', coalesce((select jsonb_agg(ev.j order by ev.created_at, ev.id) from events ev where ev.task_id = x.id), '[]'),
          'msgs', coalesce((select jsonb_agg(jsonb_build_object('at', m.created_at, 'reply', m.reply_to_id is not null)
              order by m.created_at)
            from public.messages m
            where m.task_id = x.id and m.sender_id = p_person and m.kind = 'text' and m.deleted_at is null), '[]')))
        from mine x), '[]'),
      'given', coalesce((
        select jsonb_agg(jsonb_build_object('id', g.id, 'title', g.title, 'priority', g.priority, 'status', g.status,
          'private', g.private, 'created_by', g.created_by, 'created_at', g.created_at, 'due_date', g.due_date,
          'completed_at', g.completed_at,
          'assignees', (select jsonb_agg(jsonb_build_object('id', a.user_id, 'assigned_at', a.created_at,
              'acknowledged_at', a.acknowledged_at, 'planned_min', a.planned_min) order by a.created_at)
            from public.task_assignees a where a.task_id = g.id),
          'events', coalesce((select jsonb_agg(ev.j order by ev.created_at, ev.id) from events ev where ev.task_id = g.id), '[]'),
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

-- Access ------------------------------------------------------------------------------------------
-- Signed-in people only; the function itself says who may see whose numbers.

revoke all on function public.person_kpis(uuid, date, date) from public, anon, authenticated;
grant execute on function public.person_kpis(uuid, date, date) to authenticated;
