-- The team dashboard on /overview (Phase 5 of the plan of 23 Oct 2026): what's at risk this week, and
-- who is carrying the load.
--
--   team_dashboard  the headline counts, the deadline runway (open work due within a week, or overdue)
--                   and the reviewers who send work back far more often than others (#25), in one read.
--
-- Who may look: Top Management (their team is every active person but themselves) and managers (the
-- active people below them, private.below). Anyone else is refused. The tasks: not in the bin, seen by
-- the caller (private.can_see_task), and with someone from the team on them or given by the caller.
-- Chat text reaches only the people on the task (private.is_task_member); anyone else learns only who
-- wrote and when.
--
-- Security definer: the history (private.task_events) has no API access, and the send-back rates
-- are company-wide. Reads private.task_events and private.can_see_task
-- (20261023173601_history_extend_alerts.sql) and private.below (20261018142833_team_below.sql).
--
-- {
--   today,                    the company day (Asia/Kolkata)
--   counts: { overdue (open, due before today, in review too: D3), in_review, finished_7d (done on
--             today or the 6 days before), minutes_today (the team's time started today, a running
--             timer up to now, at most 24 h each, as team_overview counts it), running_now (the team's
--             timers on now), open_no_due, due_later (open, due after today + 7), columns (how many
--             tasks each runway column holds in all, Overdue to In 3–7 days) },
--   runway: [ { id, title, priority, status, due_date, first_due (its first due date: the first
--               old date a due-date change moved it from, else due_date), mine (the caller gave it),
--               update_asked_at, handed_in_at (in review: when it was last handed in), created_at,
--               created_by {id, full_name, avatar_path},
--               assignees [{id, full_name, avatar_path, acknowledged_at}],
--               last_event {kind, at, actor (first name, null: nobody signed in), new_due} | null,
--               last_message {sender (first name), at, body and voice (people on the task only, else
--               null and false)} | null } ]
--             open work due by today + 7, overdue included, by due date, then priority (high first),
--             then title; at most 40 in each column (counts.columns has the totals),
--   review_flags: [ { person_id, sent_back_pct, typical_pct } ]  the team's reviewers who, in the last
--             90 company days, decided 10 or more reviews on tasks the caller can see and someone else
--             is on, sent back 5 or more, at 2 or more times the typical rate. A review is an approval or
--             a send-back (approved, returned); a send-back for the rate is returned or reopened; typical
--             is the median rate of everyone, company-wide, who decided 5 or more, given 5 or more such
--             reviewers (the KPI page's reviews_baseline, person_kpis); the bin left out.
-- }
create function public.team_dashboard() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  v_role text := (select private.my_role());
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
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
    -- The team's tasks first, so the visibility rule (a walk down the chain for a manager) runs on those only.
    with team_tasks as materialized (
      select t.id, t.title, t.priority, t.status, t.due_date, t.created_by, t.created_at, t.completed_at, t.update_asked_at
      from public.tasks t
      where t.deleted_at is null
        and (t.created_by = me or exists (select 1 from public.task_assignees a where a.task_id = t.id and a.user_id = any (v_team)))
    ), scope as materialized (
      select * from team_tasks where private.can_see_task(id)
    ), open_work as (
      select * from scope where status <> 'done'
    ), on_runway as (
      -- Its column: 0 overdue, 1 today, 2 tomorrow, 3 in 2 days, 4 in 3–7 days (lib/dashboard.ts column()).
      select o.*, case when o.due_date < v_today then 0 when o.due_date = v_today then 1
        when o.due_date = v_today + 1 then 2 when o.due_date = v_today + 2 then 3 else 4 end as col
      from open_work o where o.due_date <= v_today + 7
    ), runway as (
      -- At most 40 a column, so a pile in one (a flood of overdue work) can't push the others off.
      select * from (
        select r.*, row_number() over (partition by r.col
          order by r.due_date, case r.priority when 'high' then 0 when 'medium' then 1 else 2 end, r.title) as n
        from on_runway r) x
      where n <= 40
    ), logged as (
      select e.minutes, e.started_at from public.time_entries e
      where e.task_id in (select id from scope) and e.user_id = any (v_team)
        and (e.minutes is null or (e.started_at at time zone 'Asia/Kolkata')::date = v_today)
    ), reviews as (
      select e.actor_id as id,
        count(*) filter (where e.kind in ('approved', 'returned')) as decided,
        count(*) filter (where e.kind in ('returned', 'reopened')) as sent_back
      from private.task_events e join public.tasks t on t.id = e.task_id
      where e.kind in ('approved', 'returned', 'reopened') and e.actor_id is not null and t.deleted_at is null
        and (e.created_at at time zone 'Asia/Kolkata')::date between v_today - 89 and v_today
      group by e.actor_id
    ), team_reviews as (
      -- The team's own decisions, counted only on tasks the caller can see and someone else is on, as
      -- the KPI page counts them (person_kpis; lib/kpi.ts #25): a flag never rests on hidden work.
      select e.actor_id as id,
        count(*) filter (where e.kind in ('approved', 'returned')) as decided,
        count(*) filter (where e.kind in ('returned', 'reopened')) as sent_back
      from private.task_events e join public.tasks t on t.id = e.task_id
      where e.kind in ('approved', 'returned', 'reopened') and e.actor_id = any (v_team) and t.deleted_at is null
        and (e.created_at at time zone 'Asia/Kolkata')::date between v_today - 89 and v_today
        and exists (select 1 from public.task_assignees a where a.task_id = t.id and a.user_id <> e.actor_id)
        and private.can_see_task(t.id)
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
          'last_message', (select jsonb_build_object('sender', split_part(p.full_name, ' ', 1), 'at', m.created_at,
              'body', case when private.is_task_member(r.id) then left(m.body, 140) end,
              'voice', private.is_task_member(r.id) -- a voice note is chat too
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

-- Access ------------------------------------------------------------------------------------------
-- New functions start out executable by everyone; only signed-in people may ask, and the function
-- itself turns away everyone but managers and Top Management.

revoke all on function public.team_dashboard() from public, anon, authenticated;
grant execute on function public.team_dashboard() to authenticated;
