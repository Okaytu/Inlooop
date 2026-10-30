-- Chat lines that say what happened, and no asking for an update on work waiting for your own review
-- (QA trial of 24 Oct 2026: T23, T31; suspects K-S4, K-S5).
--
--   1. Work going back says which way, as the history (task_events) already tells them apart: the
--      person doing it "took this back from review" (taken_back), the person who gave it "sent this
--      back" (returned, with the reason after it) or "reopened this task" once approved (reopened).
--      Before, all three read "reopened this task".
--   2. Taking yourself off a task reads "left this task", and putting yourself on it "joined this task",
--      not "Anil removed Anil Sharma".
--   3. The bell and the pop-ups can tell a chat row whose newest line is one of these lines (an update)
--      from one whose newest line someone wrote or sent: my_notifications and push_target give
--      activity.
--   4. The person who gave a task can't ask for an update while it waits for their own review: the work
--      is with them.
--
-- Lines already in chats keep their words. Replaced functions keep their grants.
-- Rebuilt from their latest versions (a later change to any of them must be carried over here):
--   private.task_activity      20261016180729_init.sql:248-272
--   private.assignee_activity  20261016180729_init.sql:289-313
--   public.ask_for_update      20261018071511_bell.sql:65-86
--   public.my_notifications    20261018071511_bell.sql:124-148
--   public.push_target         20261018134404_push_popup_photo.sql:12-44

-- 1. Status lines ------------------------------------------------------------------------------------

-- Status and due-date changes appear in the task's chat as activity lines.
create or replace function private.task_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
begin
  if me is null then
    return null;
  end if;
  if new.status is distinct from old.status then
    insert into public.messages (task_id, sender_id, kind, body) values (new.id, me, 'activity', case
      when new.status = 'in_review' then 'sent this for review'
      when new.status = 'done' and old.status = 'in_review' then 'approved this task'
      when new.status = 'done' then 'marked this done'
      when old.status = 'in_review' and me <> new.created_by then 'took this back from review'
      when old.status = 'in_review' then 'sent this back'
      when old.status = 'done' then 'reopened this task'
      else 'changed the status to ' || case new.status when 'todo' then 'To do' else 'In progress' end
    end);
  end if;
  if new.due_date is distinct from old.due_date then
    insert into public.messages (task_id, sender_id, kind, body) values (new.id, me, 'activity', case
      when new.due_date is null then 'removed the due date'
      else 'changed the due date to ' || to_char(new.due_date, 'FMDD Mon')
    end);
  end if;
  return null;
end $$;

-- 2. People lines ------------------------------------------------------------------------------------

-- Added, removed and "Got it" appear in the chat; new assignees get a notification.
-- A new task's first assignees get no "added" line: inside the creating transaction the
-- task's created_at equals now(). Yourself: "joined this task" and "left this task".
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
    end if;
  elsif old.acknowledged_at is null and new.acknowledged_at is not null then
    insert into public.messages (task_id, sender_id, kind, body) values (new.task_id, new.user_id, 'activity', 'tapped Got it');
  end if;
  return null;
end $$;

-- 3. The bell and pop-ups ----------------------------------------------------------------------------

-- Your latest 30 rows, newest first, and how many of all your rows are unread. A chat row steps back
-- while the newest thing in its chat has a row of its own (20261018071511_bell.sql). A reopen's reason
-- comes from its message, as it stands now: edited, or gone once deleted. activity: the row's newest
-- chat line is an activity line (an update), not someone's words or file. Runs as the caller, so the
-- read rule picks the rows.
create or replace function public.my_notifications() returns jsonb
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
          else n.preview end,
        'activity', exists (select 1 from public.messages m where m.id = n.message_id and m.kind = 'activity')
      ) order by n.created_at desc, n.kind)
      from (select * from shown order by created_at desc limit 30) n
      join public.tasks t on t.id = n.task_id
      left join public.profiles p on p.id = n.actor_id), '[]'))
$$;

-- One bell row as a pop-up, and the devices to send it to. Null when there's nothing to send: the row
-- is read or gone, its task is in the bin, its person is deactivated or has no device, or it's a chat
-- row standing back behind a row of its own for the same event, as in the bell
-- (20261018071511_bell.sql). text: for chat things the message, or what the actor did ("changed the
-- status to In progress", "sent a file"); a reopen's reason; else the row's preview. said: text is
-- someone's own words ("Ravi: …") rather than what they did ("Ravi sent a file"). activity: text is an
-- activity line (an update), as in the bell. actor_photo: the pop-up's picture. Runs as the caller:
-- the app's server key.
create or replace function public.push_target(p_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', n.id, 'kind', n.kind, 'count', n.count, 'created_at', n.created_at,
    'task', jsonb_build_object('id', t.id, 'title', t.title),
    'actor', a.full_name,
    'actor_photo', a.avatar_path, -- in the public avatars bucket
    'text', case when n.kind in ('message', 'mention', 'reopened') then x.text else n.preview end,
    'said', coalesce(x.said, false),
    'activity', coalesce(x.activity, false),
    'devices', (select jsonb_agg(jsonb_build_object('endpoint', d.endpoint, 'p256dh', d.p256dh, 'auth', d.auth))
      from public.push_subscriptions d where d.user_id = n.user_id))
  from public.notifications n
  join public.tasks t on t.id = n.task_id and t.deleted_at is null
  join public.profiles u on u.id = n.user_id and u.deactivated_at is null
  left join public.profiles a on a.id = n.actor_id
  left join lateral (
    select case
        when m.deleted_at is not null then null
        when m.kind = 'activity' then m.body
        when m.body <> '' then left(m.body, 300)
        when exists (select 1 from public.attachments f where f.message_id = m.id and f.duration_ms is not null) then 'sent a voice note'
        else 'sent a file'
      end as text,
      m.kind = 'text' and m.body <> '' as said,
      m.kind = 'activity' as activity
    from public.messages m
    where m.id = n.message_id and n.kind in ('message', 'mention', 'reopened')
  ) x on true
  where n.id = p_id and n.read_at is null
    and exists (select 1 from public.push_subscriptions d where d.user_id = n.user_id)
    and not (n.kind = 'message' and exists (
      select 1 from public.notifications o
      where o.user_id = n.user_id and o.task_id = n.task_id and o.kind <> 'message' and o.created_at = n.created_at))
$$;

-- 4. Asking for an update ----------------------------------------------------------------------------

-- Asking for an update, as before, and the people doing the work hear it in the bell. The asker is
-- never one of them, and never the person who gave it while it waits for their own review.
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
  if exists (select 1 from public.tasks where id = p_task and status = 'in_review' and created_by = (select auth.uid())) then
    raise exception using errcode = '22023', message = 'This task is waiting for your review. Approve it or reopen it.';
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
