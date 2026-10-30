-- The owner's powers (owner, 24 Oct 2026): the owner (profiles.is_owner, one person, always in Top
-- Management: 20261018085948_orgchart.sql) stands outside the chain.
--
--   1. Sees every task, private ones and the bin included. Nothing new: the owner is always Top
--      Management, and private.can_see_task already shows Top Management all of them.
--   2. Reads and writes every task's chat (messages, replies, files and voice notes, and their stored
--      objects) and every checklist (add, change, tick, remove), as if on the task.
--   3. Gives work to anyone active, other Top Management included: in New task, when editing their own
--      task and when @ adding people to it.
--
-- Not changed: being on a task still means being its creator or an assignee (private.is_task_member,
-- private.task_members). That decides who edits, extends, reopens or bins it (the creator), who moves
-- its status and logs time (the people on it), and who hears about it in the bell. So the owner, off a
-- task, changes none of those and is told nothing about it; their messages reach the people on it as
-- anyone's do.
--
-- "Seen": the owner, off a task, leaves no read behind. mark_task_read records a read only for the
-- people on the task (unchanged), and "Seen" (others_read_at) waits only for them. The owner sees the
-- reads of the people on it, so their own messages show "Seen" too; their own chat, never read before,
-- opens at the end with no "new messages" line (my_read_at is now).
--
-- One helper, private.is_owner(), joins private.is_task_member wherever a rule is about the chat or
-- the checklist. Rebuilt from their latest versions (a later change to any of them must be carried
-- over here):
--   private.can_assign                     20261016180729_init.sql:143-151
--   public.send_message                    20261017143451_live_chat.sql:185-229
--   public.edit_message                    20261023173601_history_extend_alerts.sql:215-246
--   public.delete_message                  20261023173601_history_extend_alerts.sql:248-275
--   public.save_checklist_item             20261017171739_checklists_and_time.sql:108-141
--   public.tick_checklist_item             20261017171739_checklists_and_time.sql:145-162
--   public.delete_checklist_item           20261017171739_checklists_and_time.sql:165-179
--   public.task_thread                     20261017171739_checklists_and_time.sql:444-485
-- and these rules, each changed only by "or the owner":
--   "Members read the chat", "Members see the files", "Members see who has read"   20261016180729_init.sql
--   "Members post as themselves"                                                   20261017163005_chat_review_fixes.sql
--   "Members add files from their task's folder"                                   20261017143451_live_chat.sql
--   "Members see the checklist"                                                    20261017171739_checklists_and_time.sql
--   "Inloop: task members read files"                                              20261017091617_new_task_review_fixes.sql
--   "Inloop: task members upload files"                                            20261016180729_init.sql

-- Whether the caller is the owner (and active).
create function private.is_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and is_owner and deactivated_at is null)
$$;

-- Who may give work to whom: as before, and the owner anyone active.
create or replace function private.can_assign(p_person uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
    where p.id = p_person and p.deactivated_at is null and (
      p.id = (select auth.uid())
      or (select private.is_owner())
      or (p.role <> 'top_management' and (select private.my_role()) = 'top_management')
      or (p.manager_id = (select auth.uid()) and (select private.my_role()) = 'manager')))
$$;

-- The chat and its files ----------------------------------------------------------------------------

-- On messages a bare call, not (select …): posting checks a reply against messages itself, and Postgres
-- refuses a rule on messages with a subquery while it is applying one ("infinite recursion").
alter policy "Members read the chat" on public.messages
  using (private.is_task_member(task_id) or private.is_owner());
alter policy "Members post as themselves" on public.messages
  with check (sender_id = (select auth.uid()) and (private.is_task_member(task_id) or private.is_owner())
    and (reply_to_id is null or exists (
      select 1 from public.messages r where r.id = messages.reply_to_id and r.task_id = messages.task_id)));
alter policy "Members see the files" on public.attachments
  using (private.is_task_member(task_id) or (select private.is_owner()));
alter policy "Members add files from their task's folder" on public.attachments
  with check (
    uploaded_by = (select auth.uid()) and (private.is_task_member(task_id) or (select private.is_owner()))
    and private.task_of(file_path) = task_id
    and (message_id is null or exists (
      select 1 from public.messages m
      where m.id = message_id and m.task_id = attachments.task_id and m.sender_id = (select auth.uid())
        and m.deleted_at is null)));
-- Read, not write: the owner sees "Seen", and records no read of their own (see the top).
alter policy "Members see who has read" on public.task_reads
  using (private.is_task_member(task_id) or (select private.is_owner()));
-- Deleting stored files stays as it was: a deleted message's files go through the server
-- (delete_message returns them), and uploaders remove their own unsent ones.
alter policy "Inloop: task members read files" on storage.objects
  using (
    bucket_id = 'attachments' and (private.is_task_member(private.task_of(name)) or (select private.is_owner()))
    and created_at >= (select t.created_at from public.tasks t where t.id = private.task_of(name)));
alter policy "Inloop: task members upload files" on storage.objects
  with check (bucket_id = 'attachments' and (private.is_task_member(private.task_of(name)) or (select private.is_owner())));

-- Sending, as before, and the owner on any task. @ adding people stays the creator's.
create or replace function public.send_message(p_id uuid, p_task uuid, p_body text, p_reply_to uuid default null,
  p_mentions uuid[] default '{}', p_files jsonb default '[]', p_add uuid[] default '{}')
returns void language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.messages where id = p_id and sender_id = (select auth.uid())) then
    return; -- a retry: the first try saved it
  end if;
  if not (private.is_task_member(p_task) or private.is_owner()) then
    raise exception using errcode = '42501', message = 'You’re not on this task any more.';
  end if;
  if trim(coalesce(p_body, '')) = '' and jsonb_array_length(coalesce(p_files, '[]')) = 0 then
    raise exception using errcode = '22023', message = 'Write a message or attach a file.';
  end if;
  if p_reply_to is not null and not exists (select 1 from public.messages where id = p_reply_to and task_id = p_task) then
    raise exception using errcode = '22023', message = 'That message isn’t in this chat.';
  end if;
  if coalesce(cardinality(p_add), 0) > 0 then
    if (select private.my_role()) is null or not exists (
      select 1 from public.tasks where id = p_task and created_by = (select auth.uid()) and deleted_at is null
    ) then
      raise exception using errcode = '42501', message = 'Only the person who created this task can add people to it.';
    end if;
    if exists (
      select 1 from unnest(p_add) a
      where not private.can_assign(a)
        and not exists (select 1 from public.task_assignees where task_id = p_task and user_id = a)
    ) then
      raise exception using errcode = '42501', message = 'You can assign yourself and people on your team.';
    end if;
    insert into public.task_assignees (task_id, user_id)
    select distinct p_task, a from unnest(p_add) a
    where a <> (select auth.uid())
      and not exists (select 1 from public.task_assignees where task_id = p_task and user_id = a)
    on conflict do nothing; -- the same send twice at once
  end if;
  insert into public.messages (id, task_id, sender_id, body, reply_to_id, mentions)
  values (p_id, p_task, (select auth.uid()), coalesce(p_body, ''), p_reply_to, coalesce(p_mentions, '{}'))
  on conflict (id) do nothing;
  if found then
    insert into public.attachments (task_id, message_id, uploaded_by, file_name, file_path, mime_type, size, duration_ms)
    select p_task, p_id, (select auth.uid()), f.file_name, f.file_path, f.mime_type, f.size, f.duration_ms
    from jsonb_to_recordset(coalesce(p_files, '[]'))
      as f (file_name text, file_path text, mime_type text, size bigint, duration_ms int);
  end if;
end $$;

-- Editing and deleting your own message, as before, and the owner theirs on any task.
create or replace function public.edit_message(p_id uuid, p_body text) returns void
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
  update public.messages set body = v_body, edited_at = now(), updated_at = now() where id = p_id;
  v_name := (select split_part(full_name, ' ', 1) from public.profiles where id = v_msg.sender_id);
  update public.notifications set preview = left(case
      when kind = 'mention' then v_body
      when v_body = '' then v_name || ' sent a file'
      else v_name || ': ' || v_body
    end, 140)
  where message_id = p_id and user_id in (select private.task_members(v_msg.task_id));
end $$;

create or replace function public.delete_message(p_id uuid) returns text[]
language plpgsql security definer set search_path = '' as $$
declare
  v_msg public.messages;
  v_paths text[];
begin
  select * into v_msg from public.messages
  where id = p_id and sender_id = (select auth.uid()) and kind = 'text'
    and (private.is_task_member(task_id) or private.is_owner())
  for update;
  if not found then
    raise exception using errcode = '42501', message = 'You can only delete your own messages.';
  elsif v_msg.deleted_at is not null then
    return '{}'; -- already deleted (a retry)
  elsif exists (select 1 from private.task_events where reason_id = p_id) then
    raise exception using errcode = '22023', message = 'This is the reason for sending work back or moving its due date, so it stays as written.';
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

-- A task's chat and files, as before. The owner, off the task, has never read it: it opens at the end,
-- with no "new messages" line.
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
       where a.task_id = p_task and a.user_id = (select auth.uid())),
      case when private.is_owner() and not private.is_task_member(p_task) then now() end)
  )
$$;

-- The checklist -----------------------------------------------------------------------------------

alter policy "Members see the checklist" on public.checklist_items
  using (private.is_task_member(task_id) or (select private.is_owner()));

-- As before, and the owner on any task. An item's person is still someone on the task.
create or replace function public.save_checklist_item(p_id uuid, p_task uuid, p_title text, p_note text default '',
  p_person uuid default null, p_due date default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_open boolean := private.is_task_open(p_task);
  v_title text := trim(coalesce(p_title, ''));
  v_note text := trim(coalesce(p_note, ''));
begin
  if not (private.is_task_member(p_task) or private.is_owner()) then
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

create or replace function public.tick_checklist_item(p_id uuid, p_done boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_task uuid := (select task_id from public.checklist_items where id = p_id);
  v_open boolean := private.is_task_open(v_task);
begin
  if v_task is null then
    raise exception using errcode = '22023', message = 'This item was removed.'; -- ids are random: this tells no one anything
  elsif not (private.is_task_member(v_task) or private.is_owner()) then
    raise exception using errcode = '42501', message = 'Only the people on this task can change its checklist.';
  elsif not v_open then
    raise exception using errcode = '22023', message = 'This task is done or in the bin, so its checklist can’t change.';
  end if;
  update public.checklist_items set done_at = case when p_done then coalesce(done_at, now()) end where id = p_id;
  if not found then
    raise exception using errcode = '22023', message = 'This item was removed.'; -- just now, by someone else
  end if;
end $$;

create or replace function public.delete_checklist_item(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_task uuid := (select task_id from public.checklist_items where id = p_id);
  v_open boolean := private.is_task_open(v_task);
begin
  if v_task is null then
    return; -- already removed (a retry)
  elsif not (private.is_task_member(v_task) or private.is_owner()) then
    raise exception using errcode = '42501', message = 'Only the people on this task can change its checklist.';
  elsif not v_open then
    raise exception using errcode = '22023', message = 'This task is done or in the bin, so its checklist can’t change.';
  end if;
  delete from public.checklist_items where id = p_id;
end $$;

-- Access ------------------------------------------------------------------------------------------
-- Replaced functions keep their grants. The helper runs as the person, inside the rules above.

revoke all on function private.is_owner() from public, anon, authenticated;
grant execute on function private.is_owner() to authenticated;
