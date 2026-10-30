-- Three QA fixes (docs/qa/BUGS.md, 26 Oct 2026).
--
-- 1. H015 A handover left the previous person in the dark: taking them off a task deleted every bell
--    row of theirs about it and put nothing in its place, and the task itself left their side, so the
--    work simply vanished. They now get one row, "<Who> moved <task> to someone else" — a new kind,
--    handed_over, the only kind the bell shows for a task its reader can no longer see. It carries the
--    title as it was when it happened (stored in the row, so a rename or a bin afterwards never reaches
--    them) and who did it, nothing from inside: no preview, no chat line, and it opens nothing.
--    Who may see or read what is otherwise unchanged (private.visible_tasks, public.task_thread give
--    them nothing); read-only access to a task you have left is a bigger, separate question.
--
-- 2. H016 More than 24 hours could be logged on one day: each entry was checked on its own (1 minute
--    to 24 hours) and the day was never added up, so 13h and then 12h both went in, across tasks too.
--    public.save_time, the one door every hand-typed entry goes through, now adds up the person's
--    finished minutes for that day across all their tasks and refuses what would pass 24 hours.
--    A running timer counts for nothing until it stops (as everywhere else), and correcting your own
--    entry down is always allowed: the entry being written is left out of the sum.
--
-- 3. H017 "Hours this week" on a Team overview card counted a timer still running, up to a flat 24
--    hours, while that person's own KPI page counts finished time only — the two screens could be a
--    day apart (the owner, 26 Oct 2026: the card must match the KPI page). minutes_7d now sums
--    finished entries only. The "Timer on" badge stays: running is still bool_or(e.minutes is null).
--
-- Copied from their newest versions (a later change to any of them must be carried over here):
--   notifications_kind_check        20261023173601_history_extend_alerts.sql:323-326
--   private.assignee_activity       20261024104641_activity_wording.sql:60-86
--   public.my_notifications         20261026110000_fast_reads.sql:59-93
--   public.save_time                20261017171739_checklists_and_time.sql:213-240
--   public.team_overview            20261026110000_fast_reads.sql:467-531

-- 1. A silent handover ------------------------------------------------------------------------------

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in
  ('assigned', 'message', 'mention', 'due_soon', 'update_asked', 'reopened', 'review', 'approved', 'over_time',
   'due_in_2_days', 'overdue', 'extended', 'handed_over'));

-- As before, and the person taken off a task is told so.
create or replace function private.assignee_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  who text := (select full_name from public.profiles where id = coalesce(new.user_id, old.user_id));
begin
  if tg_op = 'INSERT' then
    if new.user_id is distinct from me then
      insert into public.notifications (user_id, task_id, kind, actor_id)
      values (new.user_id, new.task_id, 'assigned', me);
    end if;
    if me is not null and not exists (select 1 from public.tasks where id = new.task_id and created_at = now()) then
      insert into public.messages (task_id, sender_id, kind, body) values (new.task_id, me, 'activity',
        case when new.user_id = me then 'joined this task' else 'added ' || who end);
    end if;
  elsif tg_op = 'DELETE' then
    -- Their notifications for the task go too, so chat previews don't outlive their access.
    delete from public.notifications where user_id = old.user_id and task_id = old.task_id;
    if me is not null and exists (select 1 from public.tasks where id = old.task_id) then
      insert into public.messages (task_id, sender_id, kind, body) values (old.task_id, me, 'activity',
        case when old.user_id = me then 'left this task' else 'removed ' || who end);
      -- Someone else took it off them: one row saying so, in place of everything just deleted.
      -- Leaving a task yourself needs no telling.
      -- The title is written into the row now, as a record of what happened: they knew it while they
      -- were on the task, and shouldn't keep learning what it is called afterwards (renamed, made
      -- private, binned).
      if old.user_id is distinct from me then
        insert into public.notifications (user_id, task_id, kind, actor_id, preview)
        values (old.user_id, old.task_id, 'handed_over', me, (select title from public.tasks where id = old.task_id));
      end if;
    end if;
  elsif old.acknowledged_at is null and new.acknowledged_at is not null then
    insert into public.messages (task_id, sender_id, kind, body) values (new.task_id, new.user_id, 'activity', 'tapped Got it');
  end if;
  return null;
end $$;

-- The bell, as before, and handed_over through the visibility filter: it is the one row about a task
-- its reader may no longer see, so seen is a left join and the row quotes nothing (no preview, and
-- activity false — it has no message).
create or replace function public.my_notifications() returns jsonb
language sql stable security definer set search_path = '' as $$
  with seen as materialized (
    -- The tasks you can see that aren't in the bin, with whether you are in each one's chat.
    select v.id, v.member from private.visible_tasks() v
    join public.tasks t on t.id = v.id and t.deleted_at is null
  ), shown as materialized (
    select n.* from public.notifications n
    where n.user_id = (select auth.uid())
      and (n.task_id in (select s.id from seen s)
        -- handed_over is about a task you can no longer see, so seen can't carry it; signed in and
        -- active is the whole rule, as private.visible_tasks applies it to every other kind.
        or (n.kind = 'handed_over' and (select private.my_role()) is not null))
      and not (n.kind = 'message' and exists (
        select 1 from public.notifications s
        where s.user_id = n.user_id and s.task_id = n.task_id and s.kind <> 'message' and s.created_at = n.created_at))
  )
  select jsonb_build_object(
    'unread', (select count(*) from shown where read_at is null),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', n.id, 'kind', n.kind, 'count', n.count, 'read_at', n.read_at, 'created_at', n.created_at,
        -- A handover quotes the title it was written with, never the task's current one (see above).
        'task', jsonb_build_object('id', n.task_id, 'title', case when n.kind = 'handed_over' then n.preview else t.title end),
        'actor', case when p.id is not null
          then jsonb_build_object('id', p.id, 'full_name', p.full_name, 'avatar_path', p.avatar_path) end,
        'preview', case when n.kind = 'reopened'
          then (select left(m.body, 140) from public.messages m
            where m.id = n.message_id and m.deleted_at is null and (s.member or (select private.is_owner())))
          when n.kind = 'handed_over' then null -- its preview column holds the title, not a message
          else n.preview end,
        'activity', exists (select 1 from public.messages m
          where m.id = n.message_id and m.kind = 'activity' and (s.member or (select private.is_owner())))
      ) order by n.created_at desc, n.kind, n.id)
      -- Rows of one moment (the 9 AM reminders) in a fixed order: before, which of them made the 30th
      -- place could change from one load to the next.
      from (select * from shown order by created_at desc, kind, id limit 30) n
      join public.tasks t on t.id = n.task_id
      left join seen s on s.id = n.task_id
      left join public.profiles p on p.id = n.actor_id), '[]'))
$$;

-- 2. A day holds 24 hours ---------------------------------------------------------------------------

-- As before, and the day is added up: your finished minutes on that day, on every task, must leave
-- room for this entry. The entry being written is left out, so correcting 23h down to 1h still works.
create or replace function public.save_time(p_id uuid, p_task uuid, p_day date, p_minutes int) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_open boolean := private.is_task_open(p_task);
  v_first date := (select (created_at at time zone 'Asia/Kolkata')::date from public.tasks where id = p_task);
  v_day_min int;
begin
  if not private.is_task_member(p_task) then
    raise exception using errcode = '42501', message = 'Only the people on this task can log time on it.';
  elsif not v_open then
    raise exception using errcode = '22023', message = 'This task is done or in the bin, so its time can’t change.';
  elsif p_day is null or p_day > (now() at time zone 'Asia/Kolkata')::date then
    raise exception using errcode = '22023', message = 'Choose a day up to today.';
  elsif p_day < v_first then
    raise exception using errcode = '22023',
      message = 'Choose a day from ' || to_char(v_first, 'FMDD Mon') || ', when this task was made, up to today.';
  elsif p_minutes is null or p_minutes not between 1 and 1440 then
    raise exception using errcode = '22023', message = 'Log between 1 minute and 24 hours at a time.';
  end if;
  select coalesce(sum(e.minutes), 0) into v_day_min from public.time_entries e
  where e.user_id = (select auth.uid()) and e.id <> p_id
    and (e.started_at at time zone 'Asia/Kolkata')::date = p_day;
  if v_day_min + p_minutes > 1440 then
    raise exception using errcode = '22023', message = 'You’ve already logged '
      || trim(case when v_day_min >= 60 then (v_day_min / 60) || 'h ' else '' end
        || case when v_day_min % 60 > 0 then (v_day_min % 60) || 'm' else '' end)
      || ' on ' || to_char(p_day, 'FMDD Mon') || '. A day can hold 24 hours.';
  end if;
  insert into public.time_entries (id, task_id, user_id, started_at, minutes)
  values (p_id, p_task, (select auth.uid()), p_day::timestamp at time zone 'Asia/Kolkata', p_minutes)
  on conflict (id) do update
  set minutes = excluded.minutes,
    started_at = case when (time_entries.started_at at time zone 'Asia/Kolkata')::date = p_day
      then time_entries.started_at else excluded.started_at end
  where time_entries.user_id = (select auth.uid()) and time_entries.task_id = excluded.task_id;
  if not found then
    raise exception using errcode = '42501', message = 'You can only change your own time.';
  end if;
end $$;

-- 3. The card's hours leave a running timer out -----------------------------------------------------

-- As before (20261026110000_fast_reads.sql has the shape and the rules), with one change: minutes_7d
-- sums finished entries only, so the card and the person's own KPI page say the same. running is
-- untouched, so the "Timer on" badge stays.
create or replace function public.team_overview(p_from date default null, p_to date default null)
returns table (
  id uuid, full_name text, avatar_path text, role text, manager_id uuid, away_until date,
  open_assigned int, in_review int, done_7d int, overdue int, minutes_7d int, running boolean,
  planned_open_min int, spent_open_min int
)
language sql stable security definer set search_path = '' as $$
  with bounds as (
    select x.d, coalesce(p_to, x.d) as hi from (select (now() at time zone 'Asia/Kolkata')::date as d) x
  ), today as (
    select b.d, b.hi, coalesce(p_from, b.hi - 6) as lo from bounds b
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
      count(*) filter (where t.status = 'done'
        and (t.completed_at at time zone 'Asia/Kolkata')::date between today.lo and today.hi) as done_7d,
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
      -- Finished time only: a timer still running is in running, never in the hours.
      sum(e.minutes) filter (where (e.started_at at time zone 'Asia/Kolkata')::date between today.lo and today.hi)
        as minutes_7d,
      bool_or(e.minutes is null) as running
    from cards c
    join public.time_entries e on e.user_id = c.id
    join public.tasks t on t.id = e.task_id
    join seen v on v.id = t.id
    cross join today
    -- only what either figure reads: the period, and timers running
    where t.deleted_at is null
      and ((e.started_at at time zone 'Asia/Kolkata')::date between today.lo and today.hi or e.minutes is null)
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
