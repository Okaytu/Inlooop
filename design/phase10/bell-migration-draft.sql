-- The real bell (Phase 10): four more kinds of bell row, one read for the bell, and a tighter read
-- rule. Marking rows read needs nothing new: people already update read_at on their own rows (and
-- only that column), and opening a task's chat (mark_task_read) clears every row of that task,
-- whatever its kind.
--
--   update_asked  to the task's assignees, when someone asks for an update
--   reopened      to the assignees, when the creator reopens the task. The reason is read from its
--                 chat message, so editing or deleting that message (within 15 minutes) shows here too.
--   review        to the creator, when an assignee's Done sends the task for review
--   approved      to the assignees, when the creator approves it
--
-- Each of these also writes a line in the chat, and the task's chat row (kind 'message') counts that
-- line as before, so the card's unread badge still counts every unread line. In the bell, a chat row
-- steps back while the newest thing in its chat has a row of its own: the same event, in the same
-- transaction, so the same created_at (now() stays fixed through a transaction). "Ravi mentioned
-- you" then shows once, not also as "1 new message". The next message brings the chat row back.
--
-- Read rule: your own rows, and only for tasks you can see that aren't in the bin. A task's title
-- never reaches someone who can't see the task, and a binned task's rows come back if it's restored.
-- Realtime checks the same rule before it sends a row.

-- The kinds --------------------------------------------------------------------------------------

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in
  ('assigned', 'message', 'mention', 'due_soon', 'update_asked', 'reopened', 'review', 'approved'));

-- Who reads which rows -----------------------------------------------------------------------------
-- The subquery runs under the reader's own rules for tasks, so it is true only for tasks they can see.

drop policy "See your own notifications" on public.notifications;
create policy "See your own notifications on tasks you can see" on public.notifications
  for select to authenticated using (
    user_id = (select auth.uid()) and (select private.my_role()) is not null
    and exists (select 1 from public.tasks t where t.id = notifications.task_id and t.deleted_at is null));

-- Review and approval ------------------------------------------------------------------------------
-- Whatever changes the status (the panel, the board, the API) tells the other side. A change with no
-- signed-in user (the dashboard, a job) tells no one, as it writes no chat line either.

create function private.status_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
begin
  if me is null then
    return null;
  end if;
  insert into public.notifications (user_id, task_id, kind, actor_id)
  select m, new.id, case when new.status = 'in_review' then 'review' else 'approved' end, me
  from private.task_members(new.id) m
  where m <> me and case
    when new.status = 'in_review' then m = new.created_by
    else exists (select 1 from public.task_assignees a where a.task_id = new.id and a.user_id = m)
  end;
  return null;
end $$;
create trigger status_notify after update of status on public.tasks
  for each row when ((new.status = 'in_review' and old.status <> 'in_review')
    or (new.status = 'done' and old.status = 'in_review'))
  execute function private.status_notify();

-- Asking for an update, as before (20261017104924_main_page_review_fixes.sql), and now the people
-- doing the work hear it in the bell. The asker is never one of them.
create or replace function public.ask_for_update(p_task uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.can_see_task(p_task)
     or exists (select 1 from public.task_assignees where task_id = p_task and user_id = (select auth.uid())) then
    raise exception using errcode = '42501',
      message = 'Only the person who gave this task, a manager of the people on it or Top Management can ask for an update.';
  end if;
  if not exists (select 1 from public.tasks where id = p_task and status <> 'done' and deleted_at is null) then
    raise exception using errcode = '22023', message = 'This task is already done.';
  end if;
  update public.tasks set update_asked_at = now()
  where id = p_task and (update_asked_at is null or update_asked_at <= now() - interval '1 hour');
  if not found then
    raise exception using errcode = '22023', message = 'Someone asked for an update less than an hour ago.';
  end if;
  insert into public.messages (task_id, sender_id, kind, body) values (p_task, (select auth.uid()), 'activity', 'asked for an update');
  insert into public.notifications (user_id, task_id, kind, actor_id)
  select m, p_task, 'update_asked', (select auth.uid())
  from private.task_members(p_task) m
  where exists (select 1 from public.task_assignees a where a.task_id = p_task and a.user_id = m);
end $$;

-- Reopening, as before (20261017104924_main_page_review_fixes.sql), and now the assignees hear why in
-- the bell. People can't write bell rows, so this runs as definer from now on and checks for itself
-- what the table rules checked before: an active person, the task's creator, a task not in the bin.
create or replace function public.reopen_task(p_task uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_status text;
  v_creator uuid;
  v_reason uuid;
begin
  if trim(coalesce(p_reason, '')) = '' then
    raise exception using errcode = '22023', message = 'Say what needs fixing.';
  end if;
  select status, created_by into v_status, v_creator from public.tasks where id = p_task and deleted_at is null;
  if not found or v_creator <> (select auth.uid()) or (select private.my_role()) is null then
    raise exception using errcode = '42501', message = 'Only the person who created this task can reopen it.';
  end if;
  if v_status not in ('in_review', 'done') then
    raise exception using errcode = '22023', message = 'This task is already open.';
  end if;
  update public.tasks set status = 'in_progress' where id = p_task;
  insert into public.messages (task_id, sender_id, body) values (p_task, (select auth.uid()), left(trim(p_reason), 4000))
  returning id into v_reason;
  insert into public.notifications (user_id, task_id, kind, actor_id, message_id)
  select m, p_task, 'reopened', (select auth.uid()), v_reason
  from private.task_members(p_task) m
  where m <> (select auth.uid())
    and exists (select 1 from public.task_assignees a where a.task_id = p_task and a.user_id = m);
end $$;

-- The bell -----------------------------------------------------------------------------------------

-- Your latest 30 rows, newest first, and how many of all your rows are unread. A chat row steps back
-- while the newest thing in its chat has a row of its own (see the top). A reopen's reason comes from
-- its message, as it stands now: edited, or gone once deleted. Runs as the caller, so the read rule
-- above picks the rows.
create function public.my_notifications() returns jsonb
language sql stable set search_path = '' as $$
  with shown as not materialized (
    select n.* from public.notifications n
    where n.user_id = (select auth.uid())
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
          then (select left(m.body, 140) from public.messages m where m.id = n.message_id and m.deleted_at is null)
          else n.preview end
      ) order by n.created_at desc, n.kind)
      from (select * from shown order by created_at desc limit 30) n
      join public.tasks t on t.id = n.task_id
      left join public.profiles p on p.id = n.actor_id), '[]'))
$$;

-- Access -------------------------------------------------------------------------------------------
-- Replaced functions keep their grants. The trigger needs none; the app calls my_notifications.

revoke all on function private.status_notify(), public.my_notifications() from public, anon, authenticated;
grant execute on function public.my_notifications() to authenticated;
