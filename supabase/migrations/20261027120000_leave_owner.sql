-- Leave, everywhere it matters (the owner, 27 Oct 2026).
--
-- Leave in search and the task panel
--   The list's people carry their leave: task_list's creator and assignees gain away_until, so the top
--   bar's search and the task panel can say "On leave till Fri" as Team does.
--
-- Leave doesn't make work late
--   Only the leave now was kept (profiles.away_until), so leave already over was lost. Each leave is now
--   written down, in private.leave_periods, by set_away: starting one records it from today, changing it
--   moves its last day, and "I'm back" (or clearing it) ends it yesterday, or takes it out if it only
--   began today. Each stretch keeps who set it and the day it was set: someone stretching their OWN leave
--   after the day they set it adds a stretch of its own, set today. Leave on at the time of this change
--   is recorded from today: nothing earlier is known.
--   person_kpis hands the person's leave to the KPI page, and says of each task whether they are alone on
--   it; lib/kpi.ts then leaves their leave days out of how late they handed in work that was theirs alone.
--   Not a way out of lateness (security review, 27 Oct): leave they set themselves counts only for
--   stretches set by the task's due date, and a day they worked on the task isn't a leave day for it.
--   Deadlines' overdue counts are unchanged.
--
-- The owner is labelled and findable: the app reads profiles.is_owner itself (lib/data/auth.ts), so
-- nothing here.
--
-- Copied from their newest versions (a later change to any must be carried over here):
--   public.set_away     20261016195556_people.sql
--   public.person_kpis  20261027090000_done_work_counts.sql
--   public.task_list    20261026120000_update_asker_reads_chat.sql

-- One stretch of leave, both days included. Written only by set_away.
create table private.leave_periods (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  from_day date not null,
  until_day date not null,
  set_by uuid references public.profiles (id) on delete set null, -- null: recorded by this change
  set_at timestamptz not null default now(),
  check (until_day >= from_day)
);
create index on private.leave_periods (user_id, until_day);
alter table private.leave_periods enable row level security; -- no policies: definer functions only
revoke all on private.leave_periods from public, anon, authenticated;

-- The leave people are on now, from today: the start of the record.
insert into private.leave_periods (user_id, from_day, until_day)
select id, (now() at time zone 'Asia/Kolkata')::date, away_until from public.profiles
where away_until >= (now() at time zone 'Asia/Kolkata')::date;

-- The leave on now or later is the one a change moves (there is one at most: every change comes through
-- here, one at a time for each person, as the profile's row is held).
create or replace function public.set_away(p_person uuid, p_until date) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_end date := least(p_until, v_today - 1); -- back: the leave's last day (yesterday at the latest)
  v_open private.leave_periods;
begin
  if not (
    (p_person = (select auth.uid()) and (select private.my_role()) is not null)
    or (select private.my_role()) = 'top_management'
    or ((select private.my_role()) = 'manager'
        and exists (select 1 from public.profiles where id = p_person and manager_id = (select auth.uid())))
  ) then
    raise exception using errcode = '42501', message = 'You can set leave for yourself and the people who report to you.';
  end if;
  update public.profiles set away_until = p_until where id = p_person;
  if not found then
    return;
  end if;
  -- Each stretch keeps who set it and when (set_by, set_at): leave someone sets for themselves excuses a
  -- late task only for days they had set by its due date (lib/kpi.ts), so their own extension of a leave
  -- already begun is a stretch of its own, set today. Shortening or ending one changes neither.
  select * into v_open from private.leave_periods
  where user_id = p_person and until_day >= v_today order by until_day desc limit 1;
  if p_until >= v_today then
    if v_open.id is null then
      insert into private.leave_periods (user_id, from_day, until_day, set_by)
      values (p_person, v_today, p_until, (select auth.uid()));
    elsif p_until > v_open.until_day and p_person = (select auth.uid())
          and (v_open.set_at at time zone 'Asia/Kolkata')::date < v_today then
      insert into private.leave_periods (user_id, from_day, until_day, set_by)
      values (p_person, v_open.until_day + 1, p_until, (select auth.uid()));
    elsif p_until > v_open.until_day then
      update private.leave_periods set until_day = p_until, set_by = (select auth.uid()), set_at = now() where id = v_open.id;
    else
      delete from private.leave_periods where user_id = p_person and until_day >= v_today and from_day > p_until;
      update private.leave_periods set until_day = p_until where user_id = p_person and from_day <= p_until and until_day > p_until;
    end if;
  else
    delete from private.leave_periods where user_id = p_person and until_day >= v_today and from_day > v_end;
    update private.leave_periods set until_day = v_end where user_id = p_person and until_day >= v_today;
  end if;
end $$;

-- The KPI page ---------------------------------------------------------------------------------------

-- As it was, and also (the shape in 20261024062746_person_kpis.sql):
--   leave: [ {from, until} ]  the person's leave, oldest first, both days included (recorded from 27 Oct 2026)
--   tasks[].solo              nobody else is on the task now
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
        and (t.id in (select id from seen) or private.kept_for_kpi(t.id))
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
        and (t.id in (select id from seen) or private.kept_for_kpi(t.id))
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
        and (t.id in (select id from seen) or private.kept_for_kpi(t.id))
      group by e.actor_id
    ), seen_time as materialized (
      select e.task_id from public.time_entries e join public.tasks t on t.id = e.task_id
      where e.user_id = p_person and e.minutes is not null and (t.deleted_at is null or private.kept_for_kpi(t.id))
        and (e.started_at at time zone 'Asia/Kolkata')::date between v_since and p_to
        and (e.task_id in (select id from seen) or private.kept_for_kpi(e.task_id))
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

-- The list ---------------------------------------------------------------------------------------------

-- As it was, with each person's leave (away_until) on the creator and the assignees.
create or replace function public.task_list(p_bin boolean default false)
returns table (
  id uuid, title text, description text, priority text, status text, start_date date, due_date date,
  tags text[], private boolean, created_at timestamptz, completed_at timestamptz, deleted_at timestamptz,
  update_asked_at timestamptz, created_by jsonb, assignees jsonb, starred boolean, unread int, latest jsonb,
  asked_by_me boolean, checklist jsonb, progress jsonb, logged jsonb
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
    -- private.visible_tasks. Asking the whole rule per task would put private.can_see_task back in
    -- the per-row path this read was written to get out of.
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
     from public.time_entries e where e.task_id = t.id)
  from t
  order by t.created_at desc
$$;

-- Access -------------------------------------------------------------------------------------------

revoke all on function public.set_away(uuid, date), public.person_kpis(uuid, date, date), public.task_list(boolean)
  from public, anon, authenticated;
grant execute on function public.set_away(uuid, date), public.person_kpis(uuid, date, date), public.task_list(boolean)
  to authenticated;
