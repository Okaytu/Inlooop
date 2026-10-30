-- QA fixes, third batch (docs/qa, 27 Oct 2026).
--
-- The bell
--   H054 The badge counted every unread row while the list held only the newest 30, so an unread row
--        further back was counted and never shown. The list now holds every unread row (up to 100) as
--        well as the newest 30.
--   H055 A send-back from review read "reopened" in the bell and the pop-up, the same as a reopen after
--        approval. Both rows stay 'reopened' (reopen_task writes them); my_notifications and push_target
--        now say back: the row's reason is a send-back's (its history event is 'returned').
--        push_target becomes security definer to read that history (private.task_events has no API
--        access); it is still for the app's server key only.
--   H095 A timer forgotten for more than a day stopped at 24 hours with nothing to say so. Whichever way
--        it stops (stop, another timer, review, the bin, leaving), its person now gets a bell row,
--        timer_capped, to check their time.
--
-- The chat and Activity
--   H019 An extension read "changed the due date to 28 Oct". It now reads "extended the due date from
--        21 Oct to 28 Oct", from the date it had (or the one removed last), as the bell's "extended".
--   H026 A reason for sending work back, reopening or extending offered Edit and Delete and refused them
--        on save. task_thread now says locked for such a message, so the chat doesn't offer them.
--   H075 A name added while editing a message never told the person. edit_message takes the mentions,
--        as send_message does, and tells anyone on the task named for the first time.
--   H094 Deactivating someone moved their open tasks without a word, and Activity then said the person
--        taking over "created this task". Each task that moves now gets one line, "moved this from
--        <leaver> to <new person>" (in place of the added and removed lines), and the task keeps who
--        made it in tasks.made_by, which task_thread hands to Activity.
--
-- The numbers
--   H099 Deadlines' "Logged today" and "timers on" left out the viewer's own hours while Finished and the
--        runway counted their own tasks. The time now has the same scope: the team and you.
--   H102 A Team overview card counted work its person's KPI page can't show: tasks they gave themselves,
--        and work finished before it was given to them. The card's work is now the KPI page's
--        (lib/kpi.ts): given by someone else, and done only once given.
--   H048 People invited who never joined looked like staff. team_overview gives joined_at (null: invited,
--        not joined yet) for the card to say so.
--
-- Copied from their newest versions (a later change to any must be carried over here):
--   notifications_kind_check    20261026120100_handover_day_timer.sql
--   public.my_notifications     20261026120100_handover_day_timer.sql
--   public.push_target          20261026130000_task_emails.sql
--   private.task_activity       20261024104641_activity_wording.sql
--   private.assignee_activity   20261026130000_task_emails.sql
--   public.task_thread          20261026120000_update_asker_reads_chat.sql
--   public.edit_message         20261024110016_owner_powers.sql
--   public.deactivate_user      20261027090100_keep_workers.sql
--   public.team_overview        20261027090000_done_work_counts.sql
--   public.team_dashboard       20261027090000_done_work_counts.sql

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in
  ('assigned', 'message', 'mention', 'due_soon', 'update_asked', 'reopened', 'review', 'approved', 'over_time',
   'due_in_2_days', 'overdue', 'extended', 'handed_over', 'timer_capped'));

-- Who made a task, once it has moved on to someone else (deactivate_user hands a leaver's open tasks over);
-- null: it is still with the person who made it.
alter table public.tasks add column made_by uuid references public.profiles (id);
create index on public.tasks (made_by) where made_by is not null;

-- The bell ------------------------------------------------------------------------------------------

-- As before, with every unread row in the list (H054) and back on a send-back (H055).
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
  ), listed as (
    -- Every unread row (up to 100), so each one the badge counts is in the list, and the newest 30 besides.
    -- Rows of one moment (the 9 AM reminders) in a fixed order, so which of them make the cut stays put.
    (select id from shown where read_at is null order by created_at desc, kind, id limit 100)
    union
    (select id from shown order by created_at desc, kind, id limit 30)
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
          where m.id = n.message_id and m.kind = 'activity' and (s.member or (select private.is_owner()))),
        -- A reopen that sent work back from review, not one after approval: its reason is a send-back's.
        'back', n.kind = 'reopened' and exists (select 1 from private.task_events e
          where e.reason_id = n.message_id and e.kind = 'returned')
      ) order by n.created_at desc, n.kind, n.id)
      from (select * from shown where id in (select id from listed)) n
      join public.tasks t on t.id = n.task_id
      left join seen s on s.id = n.task_id
      left join public.profiles p on p.id = n.actor_id), '[]'))
$$;

-- As before, with back, as in the bell (H055). Security definer now, to read the history; only the app's
-- server key may call it, as before.
create or replace function public.push_target(p_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', n.id, 'kind', n.kind, 'count', n.count, 'created_at', n.created_at,
    'task', jsonb_build_object('id', t.id, 'title', t.title),
    'actor', a.full_name,
    'actor_photo', a.avatar_path, -- in the public avatars bucket
    'text', case when n.kind in ('message', 'mention', 'reopened') then x.text else n.preview end,
    'said', coalesce(x.said, false),
    'activity', coalesce(x.activity, false),
    'back', n.kind = 'reopened' and exists (select 1 from private.task_events e
      where e.reason_id = n.message_id and e.kind = 'returned'),
    'devices', (select jsonb_agg(jsonb_build_object('endpoint', d.endpoint, 'p256dh', d.p256dh, 'auth', d.auth))
      from public.push_subscriptions d where d.user_id = n.user_id),
    -- For the email, when whoever gave the task asked for one (or added them through the chat).
    'email', case when n.email and n.kind = 'assigned' then jsonb_build_object(
      'to', u.email, 'name', u.full_name, 'priority', t.priority, 'due_date', t.due_date,
      'description', left(t.description, 280),
      'with', (select coalesce(jsonb_agg(split_part(o.full_name, ' ', 1) order by o.full_name), '[]')
        from public.task_assignees ta join public.profiles o on o.id = ta.user_id
        where ta.task_id = t.id and ta.user_id <> n.user_id)) end)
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
    and (exists (select 1 from public.push_subscriptions d where d.user_id = n.user_id)
      or (n.email and n.kind = 'assigned'))
    and not (n.kind = 'message' and exists (
      select 1 from public.notifications o
      where o.user_id = n.user_id and o.task_id = n.task_id and o.kind <> 'message' and o.created_at = n.created_at))
$$;

-- A timer that ran more than a day stops at 24 hours (private.timer_minutes), whichever way it stops: its
-- person is told to check their time (H095). A typed 24 hours on the day it started never ran that long.
create function private.timer_capped() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.notifications (user_id, task_id, kind) values (new.user_id, new.task_id, 'timer_capped');
  return null;
end $$;
create trigger timer_capped after update of minutes on public.time_entries
  for each row when (old.minutes is null and new.minutes = 1440 and new.started_at < now() - interval '24 hours')
  execute function private.timer_capped();
revoke all on function private.timer_capped() from public, anon, authenticated;

-- The chat and Activity -----------------------------------------------------------------------------

-- As before, and an extension says so, with the date it moved on from (H019).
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
      -- Extend (extend_due_date): from its due date, or the one removed last, as extend_due_date measures it.
      when current_setting('inloop.extending', true) = 'on' then 'extended the due date '
        || coalesce('from ' || to_char(coalesce(old.due_date, private.removed_due(new.id)), 'FMDD Mon') || ' ', '')
        || 'to ' || to_char(new.due_date, 'FMDD Mon')
      else 'changed the due date to ' || to_char(new.due_date, 'FMDD Mon')
    end);
  end if;
  return null;
end $$;

-- As before, and a leaver's handover writes no added or removed lines: deactivate_user writes one line
-- for each task instead (H094).
create or replace function private.assignee_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  who text := (select full_name from public.profiles where id = coalesce(new.user_id, old.user_id));
  v_handover boolean := current_setting('inloop.handover', true) = 'on';
begin
  if tg_op = 'INSERT' then
    if new.user_id is distinct from me then
      insert into public.notifications (user_id, task_id, kind, actor_id, email)
      values (new.user_id, new.task_id, 'assigned', me, coalesce(current_setting('inloop.email', true), '') = 'on');
    end if;
    if me is not null and not v_handover
       and not exists (select 1 from public.tasks where id = new.task_id and created_at = now()) then
      insert into public.messages (task_id, sender_id, kind, body) values (new.task_id, me, 'activity',
        case when new.user_id = me then 'joined this task' else 'added ' || who end);
    end if;
  elsif tg_op = 'DELETE' then
    -- Their notifications for the task go too, so chat previews don't outlive their access.
    delete from public.notifications where user_id = old.user_id and task_id = old.task_id;
    if me is not null and exists (select 1 from public.tasks where id = old.task_id) then
      if not v_handover then
        insert into public.messages (task_id, sender_id, kind, body) values (old.task_id, me, 'activity',
          case when old.user_id = me then 'left this task' else 'removed ' || who end);
      end if;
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

-- As before, and each message says whether it is locked: the reason for a send-back, a reopen or an
-- extension, which stays as written (H026). made_by: who made the task, once it has moved on to someone
-- else, for Activity's "created this task" (H094); null otherwise.
create or replace function public.task_thread(p_task uuid) returns jsonb
language plpgsql stable security definer set search_path = '' set plan_cache_mode = force_custom_plan as $$
declare
  -- The chat's rule, exactly as the rows carry it: on the task, the owner, or an update's asker.
  v_access boolean := private.is_task_member(p_task) or private.is_owner() or private.asked_for_update(p_task);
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
          'attachments', coalesce(fm.list, '[]'),
          'locked', exists (select 1 from private.task_events e where e.reason_id = m.id)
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
        case when v_access and not private.is_task_member(p_task) then now() end),
      -- Like created_by, for anyone who can see the task.
      'made_by', (select jsonb_build_object('id', p.id, 'full_name', p.full_name, 'avatar_path', p.avatar_path)
        from public.tasks t join public.profiles p on p.id = t.made_by
        where t.id = p_task and private.can_see_task(p_task))
    )
  );
end $$;

-- As before, with the mentions the edited text makes (the chat's own rule, lib/mentions.ts): someone on
-- the task named for the first time is told, as a send tells them (private.message_notify); anyone told
-- already isn't told again (H075). The argument is new, so the function is made again.
drop function public.edit_message(uuid, text);
create function public.edit_message(p_id uuid, p_body text, p_mentions uuid[] default '{}') returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_msg public.messages;
  v_body text := trim(coalesce(p_body, ''));
  v_name text;
begin
  select * into v_msg from public.messages
  where id = p_id and sender_id = (select auth.uid()) and kind = 'text'
    and (private.is_task_member(task_id) or private.is_owner())
  for update;
  if not found then
    raise exception using errcode = '42501', message = 'You can only edit your own messages.';
  elsif v_msg.deleted_at is not null then
    raise exception using errcode = '22023', message = 'This message was deleted.';
  elsif exists (select 1 from private.task_events where reason_id = p_id) then
    raise exception using errcode = '22023', message = 'This is the reason for sending work back or moving its due date, so it stays as written.';
  elsif v_msg.created_at < now() - interval '15 minutes' then
    raise exception using errcode = '22023', message = 'You can edit a message for 15 minutes after sending it.';
  elsif v_body = '' and not exists (select 1 from public.attachments where message_id = p_id) then
    raise exception using errcode = '22023', message = 'Write something, or delete the message.';
  elsif v_body = v_msg.body then
    return; -- nothing changed (or a retry)
  end if;
  update public.messages set body = v_body, edited_at = now(), updated_at = now(),
    mentions = array(select distinct x from unnest(v_msg.mentions || coalesce(p_mentions, '{}')) x) -- everyone it ever named
  where id = p_id;
  v_name := (select split_part(full_name, ' ', 1) from public.profiles where id = v_msg.sender_id);
  update public.notifications set preview = left(case
      when kind = 'mention' then v_body
      when v_body = '' then v_name || ' sent a file'
      else v_name || ': ' || v_body
    end, 140)
  where message_id = p_id and user_id in (select private.task_members(v_msg.task_id));
  insert into public.notifications (user_id, task_id, kind, actor_id, preview, message_id)
  select m, v_msg.task_id, 'mention', v_msg.sender_id, left(v_body, 140), p_id
  from private.task_members(v_msg.task_id) m
  where m = any (p_mentions) and m <> v_msg.sender_id
    and not exists (select 1 from public.notifications n where n.message_id = p_id and n.user_id = m and n.kind = 'mention');
end $$;
revoke all on function public.edit_message(uuid, text, uuid[]) from public, anon, authenticated;
grant execute on function public.edit_message(uuid, text, uuid[]) to authenticated;

-- As before, and the handover is written down (H094): each open task that moves gets one line, said by
-- whoever deactivated them, "moved this from <leaver> to <new person>", in place of the added and removed
-- lines (private.assignee_activity), and a task they made keeps that in made_by.
create or replace function public.deactivate_user(p_user uuid, p_to uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_private_owner uuid;
  v_moved uuid[]; -- the tasks that move on, and each one's new person
  v_to uuid[];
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
  if exists (select 1 from public.profiles where id = p_user and is_owner) then
    raise exception using errcode = '22023', message = 'The owner can''t be deactivated. Hand over ownership first.';
  end if;
  if p_to = p_user or not exists (select 1 from public.profiles where id = p_to and deactivated_at is null) then
    raise exception using errcode = '22023', message = 'Choose an active person to take over.';
  end if;
  v_private_owner := case when (select role from public.profiles where id = p_to) = 'top_management' then p_to
    else (select auth.uid()) end;

  -- Their open tasks, as they are made or given to them now, and who takes each over (as below).
  select array_agg(t.id order by t.id),
    array_agg(case when not t.private then p_to when t.created_by <> p_user then t.created_by else v_private_owner end
      order by t.id)
  into v_moved, v_to
  from public.tasks t
  where t.status <> 'done' and (t.created_by = p_user
    or exists (select 1 from public.task_assignees a where a.task_id = t.id and a.user_id = p_user));

  update public.time_entries set minutes = private.timer_minutes(started_at) where user_id = p_user and minutes is null;
  -- Before their assignments go: taking them off a task would unassign these items.
  update public.checklist_items c
  set assignee_id = case when not t.private then p_to when t.created_by <> p_user then t.created_by else v_private_owner end
  from public.tasks t
  where t.id = c.task_id and c.assignee_id = p_user and t.status <> 'done';

  -- Their open work moves on even where they had done some (private.keep_worker), with the one line below.
  perform set_config('inloop.handover', 'on', true);
  insert into public.task_assignees (task_id, user_id)
  select a.task_id, case when not t.private then p_to when t.created_by <> p_user then t.created_by else v_private_owner end
  from public.task_assignees a join public.tasks t on t.id = a.task_id
  where a.user_id = p_user and t.status <> 'done'
  on conflict do nothing;
  delete from public.task_assignees a using public.tasks t
  where t.id = a.task_id and a.user_id = p_user and t.status <> 'done';
  perform set_config('inloop.handover', '', true);
  update public.tasks set made_by = coalesce(made_by, created_by), created_by = case when private then v_private_owner else p_to end
  where created_by = p_user and status <> 'done';
  insert into public.messages (task_id, sender_id, kind, body)
  select m.task_id, (select auth.uid()), 'activity',
    'moved this from ' || (select full_name from public.profiles where id = p_user) || ' to ' || p.full_name
  from unnest(v_moved, v_to) m (task_id, to_id) join public.profiles p on p.id = m.to_id;
  update public.profiles set manager_id = p_to where manager_id = p_user and deactivated_at is null;
  update public.profiles set deactivated_at = now() where id = p_user;
end $$;

-- The numbers ---------------------------------------------------------------------------------------

-- As before, with joined_at (H048), and the work counted as their KPI page counts it (H102, lib/kpi.ts):
-- given to them by someone else, never a task they gave themselves, and done only once it was theirs.
-- The row gains a column, so the function is made again.
drop function public.team_overview(date, date);
create function public.team_overview(p_from date default null, p_to date default null)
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
    -- given by someone else, as their KPI page counts it.
    where ((t.deleted_at is null and v.id is not null) or private.kept_for_kpi(t.id)) and t.created_by <> a.user_id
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
    where ((t.deleted_at is null and v.id is not null) or private.kept_for_kpi(t.id))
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
revoke all on function public.team_overview(date, date) from public, anon, authenticated;
grant execute on function public.team_overview(date, date) to authenticated;

-- As before, and "Logged today" and the timers on are the team's and your own, as Finished and the
-- runway count your own tasks too (H099).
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
