-- The rest of the fast reads, and a period on the KPI cards.
--
-- 1. Speed (the owner, 24 Oct 2026: "tons of tasks"). 20261024121500_fast_task_list.sql gave the main
--    page and the KPI cards their one-pass visibility (private.visible_tasks: the tasks the caller can
--    see, each with a member flag, worked out once for all tasks) and a manager's task list went from
--    3,631 ms to 42 ms at 5x data. The four reads left behind get the same treatment here:
--      public.my_notifications  the bell
--      public.task_thread       a task's chat
--      public.person_kpis       a person's KPI page
--      public.team_dashboard    the Deadlines page
--    The bell and the chat ran as the caller, so every row of every table they touched passed its row
--    rule (private.is_task_member, a few lookups each) — once per message, per file and per read of a
--    2,000-line chat. They now run as definer and check that rule once. The KPI page and the dashboard
--    were already definer but called private.can_see_task per task, per review and per time entry;
--    they take their tasks from private.visible_tasks instead. The rules hold exactly as before:
--    supabase/tests/rls.sql checks the set against can_see_task and is_task_member for every person
--    and every task, and design/perf/same.sql compares every read's rows before and after.
--    The plpgsql reads also plan each call for its own values (plan_cache_mode): from the 6th call on
--    one connection (the API keeps its connections) Postgres switches to a generic plan. And the bell
--    gets an index to find your rows task by task (end of file).
--    Two changes on purpose, both ties that were broken any which way, so a refresh could reorder them
--    or swap the last row shown: the bell's latest 30 (rows of one moment, the 9 AM reminders) now
--    break ties by kind and id, and the dashboard runway's tasks alike in date, priority and title by
--    id.
--    The owner's reach into every task's chat, files and checklist (private.is_owner,
--    20261024110016_owner_powers.sql) is carried over untouched: every "the people on the task" test
--    that had "or the owner" still has it, and no test gains one.
--
-- 2. The KPI cards' period (the owner, 24 Oct 2026: "PROVIDE ME FILTER FOR Week/month/year", "month
--    select which month"). public.team_overview now takes two company days (Asia/Kolkata, both
--    included) and counts the done work, the hours and the progress bar over them; with no period
--    given it counts the last 7 days, exactly as it did. "Open", "In review", "Overdue" and the
--    running timer are about now and do not move.
--
-- Also, while the runway was being rewritten: it ranks Critical first, then High, Medium and Low. No
-- task is Critical yet (another change widens the priorities); the order of the other three is as it was.
--
-- Copied from their newest versions (a later change to any of them must be carried over here):
--   public.my_notifications  20261024104641_activity_wording.sql
--   public.task_thread       20261024110016_owner_powers.sql
--   public.person_kpis       20261024062746_person_kpis.sql
--   public.team_dashboard    20261024064957_team_dashboard.sql
--   public.team_overview     20261024121500_fast_task_list.sql
-- private.visible_tasks (20261024121500_fast_task_list.sql) is private.can_see_task and
-- private.is_task_member for every task at once: change them together.

-- The bell ------------------------------------------------------------------------------------------

-- As before: your latest 30 rows, newest first, and how many of all your rows are unread. The read
-- rule was the row rule on notifications ("See your own notifications on tasks you can see",
-- 20261018071511_bell.sql): your own rows, on tasks you can see that aren't in the bin. Running as
-- definer, that set is private.visible_tasks once instead of a visibility walk per row, and the member
-- flag it brings decides what a row may quote (a reopen's reason, and whether the newest chat line is
-- an activity line) — the chat's rule, the owner included, as the chat's own row rule applies it.
-- A chat row steps back while the newest thing in its chat has a row of its own
-- (20261018071511_bell.sql). A reopen's reason comes from its message, as it stands now: edited, or
-- gone once deleted. activity: the row's newest chat line is an activity line (an update), not
-- someone's words or file (20261024104641_activity_wording.sql).
create or replace function public.my_notifications() returns jsonb
language sql stable security definer set search_path = '' as $$
  with seen as materialized (
    -- The tasks you can see that aren't in the bin, with whether you are in each one's chat.
    select v.id, v.member from private.visible_tasks() v
    join public.tasks t on t.id = v.id and t.deleted_at is null
  ), shown as materialized (
    select n.* from public.notifications n
    where n.user_id = (select auth.uid()) and n.task_id in (select s.id from seen s)
      and not (n.kind = 'message' and exists (
        select 1 from public.notifications s
        where s.user_id = n.user_id and s.task_id = n.task_id and s.kind <> 'message' and s.created_at = n.created_at))
  )
  select jsonb_build_object(
    'unread', (select count(*) from shown where read_at is null),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', n.id, 'kind', n.kind, 'count', n.count, 'read_at', n.read_at, 'created_at', n.created_at,
        'task', jsonb_build_object('id', t.id, 'title', t.title),
        'actor', case when p.id is not null
          then jsonb_build_object('id', p.id, 'full_name', p.full_name, 'avatar_path', p.avatar_path) end,
        'preview', case when n.kind = 'reopened'
          then (select left(m.body, 140) from public.messages m
            where m.id = n.message_id and m.deleted_at is null and (s.member or (select private.is_owner())))
          else n.preview end,
        'activity', exists (select 1 from public.messages m
          where m.id = n.message_id and m.kind = 'activity' and (s.member or (select private.is_owner())))
      ) order by n.created_at desc, n.kind, n.id)
      -- Rows of one moment (the 9 AM reminders) in a fixed order: before, which of them made the 30th
      -- place could change from one load to the next.
      from (select * from shown order by created_at desc, kind, id limit 30) n
      join public.tasks t on t.id = n.task_id
      join seen s on s.id = n.task_id
      left join public.profiles p on p.id = n.actor_id), '[]'))
$$;

-- A task's chat -------------------------------------------------------------------------------------

-- As before: the people on the task and the owner (20261024110016_owner_powers.sql) get the messages
-- with their reply quotes and files, the task's files and who has read it; anyone else an empty chat
-- (and when they joined, if they can see the task and are on it). That one rule now runs once, not for
-- every message, every file and every read, and each message's files are gathered once rather than
-- looked for among all the task's files per message. The owner, off the task, has never read it: it
-- opens at the end, with no "new messages" line.
create or replace function public.task_thread(p_task uuid) returns jsonb
language plpgsql stable security definer set search_path = '' set plan_cache_mode = force_custom_plan as $$
declare
  -- The chat's rule, exactly as the rows carry it: on the task, or the owner.
  v_access boolean := private.is_task_member(p_task) or private.is_owner();
begin
  return (
    with others as (
      select m from private.task_members(p_task) m where m <> (select auth.uid())
    ), files as materialized (
      select f.id, f.message_id, f.created_at, jsonb_build_object('id', f.id, 'file_name', f.file_name, 'mime_type', f.mime_type,
        'size', f.size, 'duration_ms', f.duration_ms, 'file_path', f.file_path, 'created_at', f.created_at,
        'uploaded_by', jsonb_build_object('id', u.id, 'full_name', u.full_name, 'avatar_path', u.avatar_path)) as file
      from public.attachments f join public.profiles u on u.id = f.uploaded_by
      where f.task_id = p_task and v_access
    ), by_message as (
      select f.message_id, jsonb_agg(f.file order by f.created_at) as list,
        (array_agg(f.file->>'file_name' order by f.created_at))[1] as first_name
      from files f where f.message_id is not null group by f.message_id
    )
    select jsonb_build_object(
      'messages', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', m.id, 'kind', m.kind, 'body', m.body, 'created_at', m.created_at,
          'edited_at', m.edited_at, 'deleted_at', m.deleted_at,
          'sender', jsonb_build_object('id', s.id, 'full_name', s.full_name, 'avatar_path', s.avatar_path),
          -- A file sent without text is quoted by its name; a deleted message by nothing.
          'reply_to', case when r.id is not null then jsonb_build_object(
            'id', r.id,
            'sender_name', split_part(rs.full_name, ' ', 1),
            'body', coalesce(nullif(left(r.body, 200), ''), fr.first_name, ''),
            'deleted', r.deleted_at is not null) end,
          'attachments', coalesce(fm.list, '[]')
        ) order by m.created_at)
        from public.messages m
        join public.profiles s on s.id = m.sender_id
        -- A reply is always in the same chat (the row rule and send_message both insist on it), so
        -- this is the quote the chat's own rule showed.
        left join public.messages r on r.id = m.reply_to_id and r.task_id = p_task
        left join public.profiles rs on rs.id = r.sender_id
        left join by_message fm on fm.message_id = m.id
        left join by_message fr on fr.message_id = r.id
        where m.task_id = p_task and v_access), '[]'),
      'attachments', coalesce((select jsonb_agg(f.file order by f.created_at) from files f), '[]'),
      'others_read_at', (
        select case when count(r.user_id) = (select count(*) from others) then min(r.last_read_at) end
        from public.task_reads r where r.task_id = p_task and r.user_id in (select m from others) and v_access),
      'my_read_at', coalesce(
        (select r.last_read_at from public.task_reads r
         where r.task_id = p_task and r.user_id = (select auth.uid()) and v_access),
        -- Never opened: from when you joined (a microsecond before, so the line that added you counts as new).
        (select a.created_at - interval '1 microsecond' from public.task_assignees a
         where a.task_id = p_task and a.user_id = (select auth.uid()) and private.can_see_task(p_task)),
        case when private.is_owner() and not private.is_task_member(p_task) then now() end)
    )
  );
end $$;

-- A person's KPI page -------------------------------------------------------------------------------

-- As before (20261024062746_person_kpis.sql has the shape and the rules). The tasks the caller can see
-- come from private.visible_tasks once, instead of private.can_see_task for each assignment, each
-- given task, each review and each time entry; and each task's history is gathered once, by task id,
-- rather than looked for among all of them per task.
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
        a.created_at as assigned_at, a.acknowledged_at, a.planned_min
      from public.task_assignees a join public.tasks t on t.id = a.task_id
      where a.user_id = p_person and t.deleted_at is null
        and (t.status <> 'done' or ((t.completed_at at time zone 'Asia/Kolkata')::date >= v_since
          and (a.created_at at time zone 'Asia/Kolkata')::date <= p_to))
        and t.id in (select id from seen)
      order by t.status = 'done', coalesce(t.completed_at, a.created_at) desc
      limit 500
    ), given as materialized (
      select t.id, t.title, t.priority, t.status, t.private, t.created_by, t.created_at, t.due_date, t.completed_at
      from public.tasks t
      where t.created_by = p_person and t.deleted_at is null
        and exists (select 1 from public.task_assignees a where a.task_id = t.id and a.user_id <> p_person)
        and (t.status <> 'done' or ((t.completed_at at time zone 'Asia/Kolkata')::date >= p_from
          and (t.created_at at time zone 'Asia/Kolkata')::date <= p_to))
        and t.id in (select id from seen)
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
        and t.id in (select id from seen)
      group by e.actor_id
    ), seen_time as materialized (
      select e.task_id from public.time_entries e join public.tasks t on t.id = e.task_id
      where e.user_id = p_person and e.minutes is not null and t.deleted_at is null
        and (e.started_at at time zone 'Asia/Kolkata')::date between v_since and p_to
        and e.task_id in (select id from seen)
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
          'completed_at', x.completed_at, 'assigned_at', x.assigned_at, 'acknowledged_at', x.acknowledged_at,
          'planned_min', x.planned_min,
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
          'completed_at', g.completed_at,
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

-- The Deadlines page -------------------------------------------------------------------------------

-- As before (20261024064957_team_dashboard.sql has the shape and the rules). The tasks the caller can
-- see, and which of their chats they are in, come from private.visible_tasks once, instead of
-- private.can_see_task for each task and each review and private.is_task_member twice for each card.
-- The runway ranks Critical first, then High, Medium and Low.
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

-- The KPI cards, over a period ----------------------------------------------------------------------

-- As before: a card for each person you oversee (everyone active but you for Top Management, everyone
-- below a manager), counted over the tasks you can see, never the bin.
--
-- New: the period. p_from and p_to are company days (Asia/Kolkata), both included, and the done work
-- (done_7d), the hours (minutes_7d) and so the progress bar are counted over them. With no period
-- given it is the last 7 days ending today, exactly as before, so a caller that asks for nothing gets
-- what it always got. open_assigned, in_review, overdue and running are about now and never move with
-- the period; a running timer counts up to now only if the day it started on is in the period.
-- The column names keep the "_7d" they were born with, so every caller and every check reads on.
drop function public.team_overview();
create function public.team_overview(p_from date default null, p_to date default null)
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
      sum(coalesce(e.minutes, least(greatest(round(extract(epoch from now() - e.started_at) / 60), 1), 1440)))
        filter (where (e.started_at at time zone 'Asia/Kolkata')::date between today.lo and today.hi) as minutes_7d,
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

-- The bell finds your rows task by task (and opening a task clears yours there): with only
-- (user_id, created_at), each look read all of a busy person's rows.
create index notifications_user_id_task_id_idx on public.notifications (user_id, task_id);

-- Access --------------------------------------------------------------------------------------------
-- Replaced functions keep their grants. team_overview was dropped and made again, so it gets its own
-- back (20261018122733_timebudget.sql granted the one it replaces).

revoke all on function public.team_overview(date, date) from public, anon, authenticated;
grant execute on function public.team_overview(date, date) to authenticated;
