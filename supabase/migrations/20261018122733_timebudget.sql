-- Time budgets (Phase 10c, design/timebudget/PLAN.md): the person who gave a task plans how long
-- each assignee should take (Ravi 4h, Priya 2h), and hears once in the bell when someone goes over.
--
-- Rules, enforced here:
--   * Only the task's creator plans time, for someone on the task, while the task isn't in the bin.
--     A plan is 1 to 100,000 minutes, or none. It changes only through set_planned_time: people can
--     read it like the rest of an assignee's row, and the table grants still let them write only
--     their own "Got it" (acknowledged_at).
--   * Someone's time on a task is their finished minutes there (a running timer counts once it
--     stops; the app shows it live). The first time it goes above their plan, the creator gets one
--     over_time row in the bell, unless the creator is that person. Dropping back to the plan or below
--     (a correction, a removed entry) or a new plan makes the next going over announce again.
--   * The task list shows each assignee's plan and time; the team overview, planned against spent
--     on each person's open tasks.
--
-- Rebuilt from their latest versions: task_list (20261017171739_checklists_and_time.sql) and
-- team_overview (20261018052015_chat_style_and_overview.sql). A later change to either must be
-- carried over here.

-- The plan, per assignee ------------------------------------------------------------------------

alter table public.task_assignees
  add column planned_min int check (planned_min between 1 and 100000),
  add column over_notified_at timestamptz; -- when their going over was announced; null: not over, or not yet told

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in
  ('assigned', 'message', 'mention', 'due_soon', 'update_asked', 'reopened', 'review', 'approved', 'over_time'));

-- Minutes as the app writes them (hours in components/TaskMeta.tsx): 45m, 4h, 6h 1m.
create function private.hours_text(p_min int) returns text
language sql immutable set search_path = '' as $$
  select case when p_min < 60 then p_min || 'm'
    else (p_min / 60) || 'h' || case when p_min % 60 > 0 then ' ' || p_min % 60 || 'm' else '' end end
$$;

-- The creator plans (p_minutes) or clears (null) one assignee's time. A real change forgets that
-- they went over, so going over the new plan is announced again; saving the same plan again (a
-- retry) changes nothing. Locks the task's row first, so a move to the bin saving at the same
-- moment finishes first and is seen.
create function public.set_planned_time(p_task uuid, p_user uuid, p_minutes int) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_creator uuid;
  v_binned boolean;
begin
  select created_by, deleted_at is not null into v_creator, v_binned from public.tasks where id = p_task for share;
  if (select private.my_role()) is null or v_creator is distinct from (select auth.uid()) then
    raise exception using errcode = '42501', message = 'Only the person who gave this task can plan its time.';
  elsif v_binned then
    raise exception using errcode = '22023', message = 'This task is in the bin, so its time can’t be planned.';
  elsif p_minutes not between 1 and 100000 then
    raise exception using errcode = '22023', message = 'Choose between 1 minute and 100,000 minutes.';
  end if;
  update public.task_assignees
  set planned_min = p_minutes,
    over_notified_at = case when planned_min is distinct from p_minutes then null else over_notified_at end
  where task_id = p_task and user_id = p_user;
  if not found then
    raise exception using errcode = '22023', message = 'Choose someone on this task.';
  end if;
end $$;

-- After any change to someone's time on a task: compare their finished minutes with their plan, and
-- tell the creator the first time they go over. Locks their assignee row, so two entries saving at
-- once, or a new plan, take turns and announce once. Nothing happens for someone not assigned (the
-- creator logging time on a task they gave), without a plan, or while the task is being removed for
-- good (its row is already gone).
create function private.time_over_plan() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_task uuid := coalesce(new.task_id, old.task_id);
  v_user uuid := coalesce(new.user_id, old.user_id);
  v_plan int;
  v_told timestamptz;
  v_creator uuid;
  v_spent int;
begin
  select a.planned_min, a.over_notified_at, t.created_by into v_plan, v_told, v_creator
  from public.task_assignees a join public.tasks t on t.id = a.task_id
  where a.task_id = v_task and a.user_id = v_user
  for update of a;
  if v_plan is null then
    return null;
  end if;
  v_spent := (select coalesce(sum(minutes), 0) from public.time_entries where task_id = v_task and user_id = v_user);
  if v_spent > v_plan and v_told is null then
    if v_creator <> v_user then
      insert into public.notifications (user_id, task_id, kind, actor_id, preview)
      values (v_creator, v_task, 'over_time', v_user,
        private.hours_text(v_spent) || ' of ' || private.hours_text(v_plan) || ' planned');
    end if;
    update public.task_assignees set over_notified_at = now() where task_id = v_task and user_id = v_user;
  elsif v_spent <= v_plan and v_told is not null then
    update public.task_assignees set over_notified_at = null where task_id = v_task and user_id = v_user;
  end if;
  return null;
end $$;
create trigger time_over_plan after insert or delete or update of minutes on public.time_entries
  for each row execute function private.time_over_plan();

-- Reads -----------------------------------------------------------------------------------------

-- The task list, as before, and each assignee now carries their plan (planned_min, or null) and their
-- finished minutes on the task (spent_min).
create or replace function public.task_list(p_bin boolean default false)
returns table (
  id uuid, title text, description text, priority text, status text, start_date date, due_date date,
  tags text[], private boolean, created_at timestamptz, completed_at timestamptz, deleted_at timestamptz,
  update_asked_at timestamptz, created_by jsonb, assignees jsonb, starred boolean, unread int, latest jsonb,
  checklist jsonb, progress jsonb, logged jsonb
)
language sql stable set search_path = '' as $$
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
      where n.task_id = t.id and n.user_id = (select auth.uid()) and n.kind = 'message' and n.read_at is null), 0),
    (select jsonb_build_object('sender', split_part(p.full_name, ' ', 1), 'body', left(m.body, 140), 'at', m.created_at,
       'voice', exists (select 1 from public.attachments a where a.message_id = m.id and a.duration_ms is not null))
     from public.messages m join public.profiles p on p.id = m.sender_id
     where m.task_id = t.id and m.kind = 'text' and m.deleted_at is null
     order by m.created_at desc limit 1),
    coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'note', c.note, 'due_date', c.due_date,
        'done', c.done_at is not null,
        'assignee', case when p.id is not null
          then jsonb_build_object('id', p.id, 'full_name', p.full_name, 'avatar_path', p.avatar_path) end)
        order by c.created_at)
      from public.checklist_items c left join public.profiles p on p.id = c.assignee_id
      where c.task_id = t.id), '[]'),
    private.checklist_progress(t.id),
    -- ponytail: each entry passes the time rule on its own; total per task in a definer helper
    -- (like checklist_progress) if the list slows down.
    (select jsonb_build_object('total_min', coalesce(sum(e.minutes), 0),
       'mine_min', coalesce(sum(e.minutes) filter (where e.user_id = (select auth.uid())), 0),
       'running_since', min(e.started_at) filter (where e.user_id = (select auth.uid()) and e.minutes is null))
     from public.time_entries e where e.task_id = t.id)
  from public.tasks t
  where (t.deleted_at is not null) = coalesce(p_bin, false)
  order by t.created_at desc
  limit 500 -- ponytail: no paging yet; add it when a person can see more than 500 tasks
$$;

-- The team overview, as before, plus planned against spent on each person's open tasks (not done,
-- never the bin, only the tasks you can see, as for open_assigned):
--   planned_open_min  the sum of their plans on those tasks (a task without one adds nothing)
--   spent_open_min    their finished minutes on the tasks they have a plan on, so the two compare like
--                     for like (time on unplanned tasks counts in minutes_7d, not here)
-- A column more means a new return type, so the function is made again and gets its grant again.
drop function public.team_overview();
create function public.team_overview()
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
      when 'manager' then p.manager_id = (select auth.uid())
      else false
    end
  order by p.full_name
$$;

-- Access ----------------------------------------------------------------------------------------
-- New functions start out executable by everyone. The helper and the trigger run only inside
-- definer code; the app calls set_planned_time and team_overview (made again). task_list was
-- replaced in place and keeps its grant. task_assignees keeps its grants: everyone who sees a row
-- reads its new columns, and nobody writes them except through the functions above.

revoke all on function private.hours_text(int), private.time_over_plan(), public.set_planned_time(uuid, uuid, int),
  public.team_overview()
  from public, anon, authenticated;
grant execute on function public.set_planned_time(uuid, uuid, int), public.team_overview() to authenticated;
