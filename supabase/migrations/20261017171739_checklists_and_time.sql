-- Checklists and time (Phase 8): a checklist with a progress bar on every task, and time logged by
-- the people on it, with a start/stop timer or by hand. The task list now carries both; the task
-- panel (and the export) reads a task's time entries with task_time.
--
-- Rules, enforced here:
--   * Everyone on the task (its creator and assignees) adds, changes, removes and ticks checklist
--     items. An item's person is someone on the task, or no one.
--   * The items are private to the task, like its chat. Their progress ("3 of 5 done") and the time
--     logged, in all and per person, are task information like the status: everyone who can see
--     the task sees them.
--   * Everyone on the task logs their own time: one running timer per person across all tasks
--     (starting one stops the other), or time added by hand for a day from the task's first day up
--     to today. A timer counts at most 24 hours. You change or remove only your own time.
--   * A done or binned task's checklist and time are final; reopening or restoring it opens them
--     again. Sending a task for review, approving it or binning it stops every timer on it. Leaving
--     a task stops your timer there and unassigns your items there. Deactivating someone stops their
--     timer and hands their items on open tasks to whoever takes their work.
--
-- Writes go only through the functions below. They run as definer, check the caller themselves and
-- explain every refusal; through the Data API the tables are read-only. Each write first locks its
-- task's row (private.is_task_open), so an approval, a move to the bin or someone being taken off
-- the task that is saving at the same moment finishes first, and the write then sees it.
--
-- Not live: like the rest of a task's details, both refresh with the task list after each change
-- (nothing new in the realtime publication).
--
-- Also, at the owner's request (17 Oct): reactions are removed from Inloop (see the end).
--
-- Rebuilt from their latest versions: task_list, task_thread and delete_message
-- (20261017143451_live_chat.sql) and deactivate_user (20261017091617_new_task_review_fixes.sql).
-- A later change to any of them must be carried over here.

-- Tables ---------------------------------------------------------------------------------------

create table public.checklist_items (
  id uuid primary key default gen_random_uuid(), -- chosen by the browser, so a retried add adds once
  task_id uuid not null references public.tasks (id) on delete cascade,
  title text not null check (char_length(trim(title)) between 1 and 200),
  note text not null default '' check (char_length(note) <= 1000),
  assignee_id uuid references public.profiles (id), -- who does it: someone on the task, or no one
  due_date date,
  done_at timestamptz, -- ticked off (struck through) since
  created_at timestamptz not null default clock_timestamp() -- items stay in the order they were added
);
create index on public.checklist_items (task_id);
create index on public.checklist_items (assignee_id);

create table public.time_entries (
  id uuid primary key default gen_random_uuid(), -- chosen by the browser for time added by hand
  task_id uuid not null references public.tasks (id) on delete cascade,
  user_id uuid not null references public.profiles (id),
  started_at timestamptz not null default now(), -- time added by hand starts at midnight of its day (company time)
  minutes int check (minutes between 1 and 1440), -- null while the timer runs; at most a day per entry
  created_at timestamptz not null default now()
);
create index on public.time_entries (task_id);
create index on public.time_entries (user_id);
-- One running timer per person, across all tasks, even when two starts arrive at once.
create unique index time_entries_one_timer on public.time_entries (user_id) where minutes is null;

alter table public.checklist_items enable row level security;
alter table public.time_entries enable row level security;
create policy "Members see the checklist" on public.checklist_items
  for select to authenticated using (private.is_task_member(task_id));
create policy "See the time on tasks you can see" on public.time_entries
  for select to authenticated using (private.can_see_task(task_id));

-- Spelled out, because from 30 Oct 2026 Supabase no longer grants new tables to the API roles by
-- itself: signed-in people read (the policies pick the rows), visitors get nothing, and the secret
-- key can manage the rows as on every other table.
revoke all on public.checklist_items, public.time_entries from public, anon, authenticated;
grant select on public.checklist_items, public.time_entries to authenticated;
grant select, insert, update, delete on public.checklist_items, public.time_entries to service_role;

-- Helpers -------------------------------------------------------------------------------------

-- Open: not done and not in the bin. Only an open task's checklist and time change. It locks the
-- task's row, so an approval, a move to the bin or an edit that takes people off the task, if one
-- is saving right now, finishes first (a stable function can't lock, hence volatile).
create function private.is_task_open(p_task uuid) returns boolean
language plpgsql volatile set search_path = '' as $$
begin
  perform 1 from public.tasks where id = p_task and status <> 'done' and deleted_at is null for share;
  return found;
end $$;

-- A timer's length when it stops: whole minutes, at least 1, at most a day (a timer forgotten for
-- days counts as one; its owner can correct it).
create function private.timer_minutes(p_started timestamptz) returns int
language sql stable set search_path = '' as $$
  select least(greatest(round(extract(epoch from now() - p_started) / 60), 1), 1440)::int
$$;

-- The checklist's progress for anyone who can see the task; its items stay private.
create function private.checklist_progress(p_task uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('done', count(done_at), 'total', count(*))
  from public.checklist_items where task_id = p_task and private.can_see_task(p_task)
$$;

-- The checklist ---------------------------------------------------------------------------------
-- Each write locks the task first (v_open), then checks who is asking, so the checks see an
-- approval or a removal that was saving at the same moment.

-- Adds an item (a new id) or changes one (its id again, with every field): anyone on the task,
-- while it is open. Up to 50 items a task. The item's person must be on the task, or be the person
-- it already has (someone deactivated since, on a reopened task), so other changes still save.
create function public.save_checklist_item(p_id uuid, p_task uuid, p_title text, p_note text default '',
  p_person uuid default null, p_due date default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_open boolean := private.is_task_open(p_task);
  v_title text := trim(coalesce(p_title, ''));
  v_note text := trim(coalesce(p_note, ''));
begin
  if not private.is_task_member(p_task) then
    raise exception using errcode = '42501', message = 'Only the people on this task can change its checklist.';
  elsif not v_open then
    raise exception using errcode = '22023', message = 'This task is done or in the bin, so its checklist can’t change.';
  elsif v_title = '' then
    raise exception using errcode = '22023', message = 'Give the item a title.';
  elsif char_length(v_title) > 200 then
    raise exception using errcode = '22023', message = 'Keep the item to 200 characters.';
  elsif char_length(v_note) > 1000 then
    raise exception using errcode = '22023', message = 'Keep the note to 1,000 characters.';
  elsif p_person is not null and p_person not in (select private.task_members(p_task))
    and p_person is distinct from (select assignee_id from public.checklist_items where id = p_id and task_id = p_task) then
    raise exception using errcode = '22023', message = 'Choose someone on this task.';
  elsif (select count(*) from public.checklist_items where task_id = p_task) >= 50
    and not exists (select 1 from public.checklist_items where id = p_id) then
    raise exception using errcode = '22023', message = 'A checklist holds up to 50 items.';
  end if;
  insert into public.checklist_items (id, task_id, title, note, assignee_id, due_date)
  values (p_id, p_task, v_title, v_note, p_person, p_due)
  on conflict (id) do update
  set title = excluded.title, note = excluded.note, assignee_id = excluded.assignee_id, due_date = excluded.due_date
  where checklist_items.task_id = excluded.task_id;
  if not found then
    raise exception using errcode = '22023', message = 'That item isn’t on this task.';
  end if;
end $$;

-- Ticks an item off (p_done) or back on: anyone on the task, while it is open. A value rather than
-- a toggle, so a retried tap can't undo itself; ticking twice keeps the first time.
create function public.tick_checklist_item(p_id uuid, p_done boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_task uuid := (select task_id from public.checklist_items where id = p_id);
  v_open boolean := private.is_task_open(v_task);
begin
  if v_task is null then
    raise exception using errcode = '22023', message = 'This item was removed.'; -- ids are random: this tells no one anything
  elsif not private.is_task_member(v_task) then
    raise exception using errcode = '42501', message = 'Only the people on this task can change its checklist.';
  elsif not v_open then
    raise exception using errcode = '22023', message = 'This task is done or in the bin, so its checklist can’t change.';
  end if;
  update public.checklist_items set done_at = case when p_done then coalesce(done_at, now()) end where id = p_id;
  if not found then
    raise exception using errcode = '22023', message = 'This item was removed.'; -- just now, by someone else
  end if;
end $$;

-- Removes an item: anyone on the task, while it is open.
create function public.delete_checklist_item(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_task uuid := (select task_id from public.checklist_items where id = p_id);
  v_open boolean := private.is_task_open(v_task);
begin
  if v_task is null then
    return; -- already removed (a retry)
  elsif not private.is_task_member(v_task) then
    raise exception using errcode = '42501', message = 'Only the people on this task can change its checklist.';
  elsif not v_open then
    raise exception using errcode = '22023', message = 'This task is done or in the bin, so its checklist can’t change.';
  end if;
  delete from public.checklist_items where id = p_id;
end $$;

-- Time ------------------------------------------------------------------------------------------

-- Starts your timer on a task you're on, while it is open. Your timer on any other task stops
-- first; one already running here keeps going (a second tap, or a retry). If two starts arrive at
-- the same moment, the first wins and the other changes nothing (the unique index decides).
create function public.start_timer(p_task uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_open boolean := private.is_task_open(p_task);
begin
  if not private.is_task_member(p_task) then
    raise exception using errcode = '42501', message = 'Only the people on this task can log time on it.';
  elsif not v_open then
    raise exception using errcode = '22023', message = 'This task is done or in the bin, so its time can’t change.';
  end if;
  update public.time_entries set minutes = private.timer_minutes(started_at)
  where user_id = (select auth.uid()) and minutes is null and task_id <> p_task;
  insert into public.time_entries (task_id, user_id) values (p_task, (select auth.uid()))
  on conflict (user_id) where minutes is null do nothing;
end $$;

-- Stops your timer on this task, if it runs there (a retry finds nothing to stop).
create function public.stop_timer(p_task uuid) returns void
language sql security definer set search_path = '' as $$
  update public.time_entries set minutes = private.timer_minutes(started_at)
  where user_id = (select auth.uid()) and task_id = p_task and minutes is null
    and (select private.my_role()) is not null
$$;

-- Time added by hand (a new id), or a correction to one of your own entries (its id again): how
-- long, and on which day (company time), from the task's first day up to today. Correcting a
-- running timer stops it. Only the people on the task, while it is open.
create function public.save_time(p_id uuid, p_task uuid, p_day date, p_minutes int) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_open boolean := private.is_task_open(p_task);
  v_first date := (select (created_at at time zone 'Asia/Kolkata')::date from public.tasks where id = p_task);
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

-- Removes one of your own entries (a running timer too), while its task is open.
create function public.delete_time(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_task uuid := (select task_id from public.time_entries where id = p_id);
  v_open boolean := private.is_task_open(v_task);
begin
  if v_task is null then
    return; -- already removed (a retry)
  elsif not exists (select 1 from public.time_entries where id = p_id and user_id = (select auth.uid()))
    or not private.is_task_member(v_task) then
    raise exception using errcode = '42501', message = 'You can only change your own time.';
  elsif not v_open then
    raise exception using errcode = '22023', message = 'This task is done or in the bin, so its time can’t change.';
  end if;
  delete from public.time_entries where id = p_id;
end $$;

-- Automatic actions ------------------------------------------------------------------------------

-- Sending a task for review (an assignee's Done), approving it (Done) or moving it to the bin
-- stops every timer on it. Its own trigger, after guard_task has turned an assignee's Done into
-- In review.
create function private.task_stops_timers() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.time_entries set minutes = private.timer_minutes(started_at)
  where task_id = new.id and minutes is null;
  return null;
end $$;
create trigger task_stops_timers after update of status, deleted_at on public.tasks
  for each row when ((new.status in ('in_review', 'done') and new.status is distinct from old.status)
    or (new.deleted_at is not null and old.deleted_at is null))
  execute function private.task_stops_timers();

-- Someone taken off a task (and not its creator, who stays on it) stops their timer there, and
-- their checklist items on it are nobody's. Skipped when the task itself is being removed.
create function private.assignee_left() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.tasks where id = old.task_id and created_by <> old.user_id) then
    update public.time_entries set minutes = private.timer_minutes(started_at)
    where task_id = old.task_id and user_id = old.user_id and minutes is null;
    update public.checklist_items set assignee_id = null where task_id = old.task_id and assignee_id = old.user_id;
  end if;
  return null;
end $$;
create trigger assignee_left after delete on public.task_assignees
  for each row execute function private.assignee_left();

-- Deactivating someone: as before, plus their running timer stops, and their checklist items on
-- open tasks go to whoever takes their place there (the replacement, or for private work the
-- task's creator or Top Management, as with their assignments). Their logged time stays theirs.
create or replace function public.deactivate_user(p_user uuid, p_to uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_private_owner uuid;
begin
  if (select private.my_role()) is distinct from 'top_management' then
    raise exception using errcode = '42501', message = 'Only Top Management can deactivate people.';
  end if;
  if p_user = (select auth.uid()) then
    raise exception using errcode = '22023', message = 'You can''t deactivate yourself.';
  end if;
  if not exists (select 1 from public.profiles where id = p_user and deactivated_at is null) then
    raise exception using errcode = '22023', message = 'This person is already deactivated.';
  end if;
  if p_to = p_user or not exists (select 1 from public.profiles where id = p_to and deactivated_at is null) then
    raise exception using errcode = '22023', message = 'Choose an active person to take over.';
  end if;
  v_private_owner := case when (select role from public.profiles where id = p_to) = 'top_management' then p_to
    else (select auth.uid()) end;

  update public.time_entries set minutes = private.timer_minutes(started_at) where user_id = p_user and minutes is null;
  -- Before their assignments go: taking them off a task would unassign these items.
  update public.checklist_items c
  set assignee_id = case when not t.private then p_to when t.created_by <> p_user then t.created_by else v_private_owner end
  from public.tasks t
  where t.id = c.task_id and c.assignee_id = p_user and t.status <> 'done';

  insert into public.task_assignees (task_id, user_id)
  select a.task_id, case when not t.private then p_to when t.created_by <> p_user then t.created_by else v_private_owner end
  from public.task_assignees a join public.tasks t on t.id = a.task_id
  where a.user_id = p_user and t.status <> 'done'
  on conflict do nothing;
  delete from public.task_assignees a using public.tasks t
  where t.id = a.task_id and a.user_id = p_user and t.status <> 'done';
  update public.tasks set created_by = case when private then v_private_owner else p_to end
  where created_by = p_user and status <> 'done';
  update public.profiles set manager_id = p_to where manager_id = p_user and deactivated_at is null;
  update public.profiles set deactivated_at = now() where id = p_user;
end $$;

-- Reads -----------------------------------------------------------------------------------------

-- The task list, as before (its latest message skips deleted ones and says whether it is a voice
-- note), plus each task's checklist (its items for the people on it, an empty list for everyone
-- else), the checklist's progress, and the time logged on it ("logged": a column can't be called
-- time): finished minutes in all and by you, and when your timer here started, if it runs.
drop function public.task_list(boolean);
create function public.task_list(p_bin boolean default false)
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
        'acknowledged_at', a.acknowledged_at) order by a.created_at)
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

-- A task's time entries, oldest first: who, which day (company time) and how long (null while a
-- timer runs). For the hours per person in the task panel, correcting your own, and the export.
-- Anyone who can see the task, by the usual rules; others get an empty list.
create function public.task_time(p_task uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', e.id, 'day', (e.started_at at time zone 'Asia/Kolkata')::date, 'minutes', e.minutes,
      'person', jsonb_build_object('id', p.id, 'full_name', p.full_name, 'avatar_path', p.avatar_path))
    order by e.started_at, e.created_at), '[]')
  from public.time_entries e join public.profiles p on p.id = e.user_id
  where e.task_id = p_task
$$;

-- Reactions are removed -------------------------------------------------------------------------
-- The owner took them out of Inloop. The chat and deleting a message no longer mention them; then
-- the table goes, with its policies and the trigger that touched their message. messages.updated_at
-- stays: edits and deletes still set it, so they still reach the chat live.

-- Deleting your own message, within 15 minutes of sending it, as before minus reactions. A "This
-- message was deleted" placeholder stays, so replies to it still make sense; its text, mentions and
-- files go, and the bell keeps no trace of the text. The text goes first, so the live updates the
-- rest sends already carry the placeholder. Returns the stored files' paths: the server removes
-- them (only a task's creator may delete files through the storage rules).
create or replace function public.delete_message(p_id uuid) returns text[]
language plpgsql security definer set search_path = '' as $$
declare
  v_msg public.messages;
  v_paths text[];
begin
  select * into v_msg from public.messages
  where id = p_id and sender_id = (select auth.uid()) and kind = 'text' and private.is_task_member(task_id)
  for update;
  if not found then
    raise exception using errcode = '42501', message = 'You can only delete your own messages.';
  elsif v_msg.deleted_at is not null then
    return '{}'; -- already deleted (a retry)
  elsif v_msg.created_at < now() - interval '15 minutes' then
    raise exception using errcode = '22023', message = 'You can delete a message for 15 minutes after sending it.';
  end if;
  v_paths := array(select file_path from public.attachments where message_id = p_id order by created_at);
  update public.messages set body = '', mentions = '{}', reply_to_id = null, deleted_at = now(), updated_at = now()
  where id = p_id;
  delete from public.attachments where message_id = p_id;
  delete from public.notifications where message_id = p_id and kind = 'mention';
  update public.notifications
  set preview = (select split_part(full_name, ' ', 1) from public.profiles where id = v_msg.sender_id) || ' deleted a message'
  where message_id = p_id;
  return v_paths;
end $$;

-- A task's chat and files, as before minus reactions: edits, deletes, voice-note lengths, the
-- quoted message's id and whether it was deleted, and when you last read the chat (the "N new
-- messages" line goes above the first message after it). Members only, by the usual rules; others
-- get an empty thread.
create or replace function public.task_thread(p_task uuid) returns jsonb
language sql stable set search_path = '' as $$
  with others as (
    select m from private.task_members(p_task) m where m <> (select auth.uid())
  ), files as (
    select f.id, f.message_id, f.created_at, jsonb_build_object('id', f.id, 'file_name', f.file_name, 'mime_type', f.mime_type,
      'size', f.size, 'duration_ms', f.duration_ms, 'file_path', f.file_path, 'created_at', f.created_at,
      'uploaded_by', jsonb_build_object('id', u.id, 'full_name', u.full_name, 'avatar_path', u.avatar_path)) as file
    from public.attachments f join public.profiles u on u.id = f.uploaded_by
    where f.task_id = p_task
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
          'body', coalesce(nullif(left(r.body, 200), ''),
            (select f.file->>'file_name' from files f where f.message_id = r.id order by f.created_at limit 1), ''),
          'deleted', r.deleted_at is not null) end,
        'attachments', coalesce((select jsonb_agg(f.file order by f.created_at) from files f where f.message_id = m.id), '[]')
      ) order by m.created_at)
      from public.messages m
      join public.profiles s on s.id = m.sender_id
      left join public.messages r on r.id = m.reply_to_id
      left join public.profiles rs on rs.id = r.sender_id
      where m.task_id = p_task), '[]'),
    'attachments', coalesce((select jsonb_agg(f.file order by f.created_at) from files f), '[]'),
    'others_read_at', (
      select case when count(r.user_id) = (select count(*) from others) then min(r.last_read_at) end
      from public.task_reads r where r.task_id = p_task and r.user_id in (select m from others)),
    'my_read_at', coalesce(
      (select r.last_read_at from public.task_reads r where r.task_id = p_task and r.user_id = (select auth.uid())),
      -- Never opened: from when you joined (a microsecond before, so the line that added you counts as new).
      (select a.created_at - interval '1 microsecond' from public.task_assignees a
       where a.task_id = p_task and a.user_id = (select auth.uid())))
  )
$$;

drop trigger reaction_touch on public.message_reactions;
drop table public.message_reactions; -- its policies go with it
drop function private.reaction_touch(), private.can_react(uuid);

-- Access ----------------------------------------------------------------------------------------
-- New functions start out executable by everyone. The progress helper runs as the person (inside
-- task_list); the other helpers and the triggers run only inside definer code; the app calls the
-- public ones. task_list was recreated, so it gets its grant again. deactivate_user, task_thread
-- and delete_message were replaced in place and keep theirs.

revoke all on function private.is_task_open(uuid), private.timer_minutes(timestamptz), private.checklist_progress(uuid),
  private.task_stops_timers(), private.assignee_left(),
  public.save_checklist_item(uuid, uuid, text, text, uuid, date), public.tick_checklist_item(uuid, boolean),
  public.delete_checklist_item(uuid), public.start_timer(uuid), public.stop_timer(uuid),
  public.save_time(uuid, uuid, date, int), public.delete_time(uuid), public.task_list(boolean), public.task_time(uuid)
  from public, anon, authenticated;
grant execute on function private.checklist_progress(uuid) to authenticated;
grant execute on function public.save_checklist_item(uuid, uuid, text, text, uuid, date),
  public.tick_checklist_item(uuid, boolean), public.delete_checklist_item(uuid), public.start_timer(uuid),
  public.stop_timer(uuid), public.save_time(uuid, uuid, date, int), public.delete_time(uuid),
  public.task_list(boolean), public.task_time(uuid)
  to authenticated;
