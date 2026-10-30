-- Live chat (Phase 7): reactions, editing and deleting your own messages, voice notes, and
-- @ adding people to a task. The chat opens at your first unread message, so the thread now
-- also says when you last read it.
--
-- Live updates (Supabase Realtime) need nothing new in the publication. messages and
-- task_reads are in it since init, so one subscription per open task (task_id=eq.<id>) hears
-- new messages and activity lines (insert), edits, deletes and reactions (each one updates the
-- message), and "Seen" (a task_reads insert or update). Realtime checks every one of these
-- against the reader's select policy. Rows Realtime can't check are avoided on purpose: it
-- can't tell who may see a removed row, so a deleted message stays as a placeholder, and
-- reactions (which are removed when untapped) stay out of the publication.

-- Messages: edited and deleted ----------------------------------------------------------------

alter table public.messages
  add column edited_at timestamptz,  -- shown as "Edited"
  add column deleted_at timestamptz, -- shown as "This message was deleted"; its text and files are gone
  add column updated_at timestamptz; -- the last edit, delete or reaction: each one reaches the chat live

-- Voice notes: an audio file with its length, up to 2 minutes (MAX_VOICE_SECONDS in
-- lib/config.ts), in a format browsers record. The bucket already takes any type up to 25 MB.
alter table public.attachments
  add column duration_ms int,
  add constraint attachments_voice_note check (duration_ms is null or (
    duration_ms between 1 and 120000
    and split_part(mime_type, ';', 1) in ('audio/webm', 'audio/ogg', 'audio/mp4')));
grant insert (duration_ms) on public.attachments to authenticated;

-- Each bell row remembers the message it quotes, so an edit or a delete can follow it there.
alter table public.notifications add column message_id uuid references public.messages (id) on delete set null;
create index on public.notifications (message_id);

create or replace function private.message_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  sender text := (select split_part(full_name, ' ', 1) from public.profiles where id = new.sender_id);
  preview text := left(case
    when new.kind = 'activity' then sender || ' ' || new.body
    when new.body = '' then sender || ' sent a file'
    else sender || ': ' || new.body
  end, 140);
begin
  insert into public.notifications as n (user_id, task_id, kind, actor_id, preview, message_id)
  select m, new.task_id, 'message', new.sender_id, preview, new.id
  from private.task_members(new.task_id) m
  where m <> new.sender_id
  on conflict (user_id, task_id) where kind = 'message' and read_at is null
  do update set count = n.count + 1, actor_id = excluded.actor_id, preview = excluded.preview,
    message_id = excluded.message_id, created_at = now();

  insert into public.notifications (user_id, task_id, kind, actor_id, preview, message_id)
  select m, new.task_id, 'mention', new.sender_id, left(new.body, 140), new.id
  from private.task_members(new.task_id) m
  where m = any (new.mentions) and m <> new.sender_id;
  return null;
end $$;

-- Your own message, for 15 minutes after sending it (EDIT_MINUTES in lib/config.ts): new text,
-- marked edited. Bell rows that quote it follow the edit. Activity lines can't be edited.
create function public.edit_message(p_id uuid, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_msg public.messages;
  v_body text := trim(coalesce(p_body, ''));
  v_name text;
begin
  select * into v_msg from public.messages
  where id = p_id and sender_id = (select auth.uid()) and kind = 'text' and private.is_task_member(task_id)
  for update;
  if not found then
    raise exception using errcode = '42501', message = 'You can only edit your own messages.';
  elsif v_msg.deleted_at is not null then
    raise exception using errcode = '22023', message = 'This message was deleted.';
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

-- Deleting your own message, within the same 15 minutes. A "This message was deleted"
-- placeholder stays, so replies to it still make sense; its text, mentions, files and reactions
-- go, and the bell keeps no trace of the text. The text goes first, so the live updates the
-- rest sends already carry the placeholder. Returns the stored files' paths: the server
-- removes them (only a task's creator may delete files through the storage rules).
create function public.delete_message(p_id uuid) returns text[]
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
  delete from public.message_reactions where message_id = p_id;
  delete from public.notifications where message_id = p_id and kind = 'mention';
  update public.notifications
  set preview = (select split_part(full_name, ' ', 1) from public.profiles where id = v_msg.sender_id) || ' deleted a message'
  where message_id = p_id;
  return v_paths;
end $$;

-- Reactions ------------------------------------------------------------------------------------
-- Four of them, one per person on each message (picking another replaces yours, tapping yours
-- again removes it), on people's messages only: not on activity lines or deleted messages, and
-- only by the task's members.

create table public.message_reactions (
  message_id uuid not null references public.messages (id) on delete cascade,
  user_id uuid not null references public.profiles (id),
  emoji text not null check (emoji in ('👍', '🙏', '✅', '👀')), -- as REACTIONS in lib/config.ts
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);
create index on public.message_reactions (user_id);

-- A message people may react to: a message (not an activity line), not deleted, in a chat the
-- caller is in. Reactions are visible by the same rule.
create function private.can_react(p_message uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.messages m
    where m.id = p_message and m.kind = 'text' and m.deleted_at is null and private.is_task_member(m.task_id))
$$;

alter table public.message_reactions enable row level security;
create policy "Members see reactions" on public.message_reactions
  for select to authenticated using (private.can_react(message_id));
create policy "Members react as themselves" on public.message_reactions
  for insert to authenticated with check (user_id = (select auth.uid()) and private.can_react(message_id));
create policy "Change your own reaction" on public.message_reactions
  for update to authenticated
  using (user_id = (select auth.uid()) and private.can_react(message_id))
  with check (user_id = (select auth.uid()) and private.can_react(message_id));
create policy "Remove your own reactions" on public.message_reactions
  for delete to authenticated using (user_id = (select auth.uid()) and (select private.my_role()) is not null);
-- A new pick is an upsert, and the Data API's upsert sets every column it sends (the message,
-- the person and the emoji), so all three need update; the policies keep it to your own row.
revoke all on public.message_reactions from anon, authenticated;
grant select, insert (message_id, user_id, emoji), update (message_id, user_id, emoji), delete
  on public.message_reactions to authenticated;

-- Reactions stay out of the realtime publication: an untapped reaction is a removed row, and
-- Realtime would send removals to anyone listening, chat member or not. Instead each change
-- touches its message (both, if a reaction moves), and the task's chat hears an update
-- Realtime does check.
create function private.reaction_touch() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.messages set updated_at = now() where id in (old.message_id, new.message_id);
  return null;
end $$;
create trigger reaction_touch after insert or update or delete on public.message_reactions
  for each row execute function private.reaction_touch();

-- Sending, with @ adding people ------------------------------------------------------------------
-- p_add: people the task's creator picked with @ who aren't on the task yet. They join it first,
-- in the same transaction (with an "added" line and their own notification), so the message's
-- mentions reach them. Only the creator adds, and only people they may assign, as when editing
-- the task. A reply must answer a message in the same chat. A retry of a saved message changes
-- nothing. p_files: [{file_name, file_path, mime_type, size, duration_ms}], already uploaded;
-- duration_ms only for a voice note.
drop function public.send_message(uuid, uuid, text, uuid, uuid[], jsonb);
create function public.send_message(p_id uuid, p_task uuid, p_body text, p_reply_to uuid default null,
  p_mentions uuid[] default '{}', p_files jsonb default '[]', p_add uuid[] default '{}')
returns void language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.messages where id = p_id and sender_id = (select auth.uid())) then
    return; -- a retry: the first try saved it
  end if;
  if not private.is_task_member(p_task) then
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

-- Files join only a live message of yours: never a "This message was deleted" placeholder.
-- ponytail: a member who catches another member's upload between storing it and sending it could
-- attach that path to their own message and delete it, removing the file. Close it by checking the
-- stored object's owner if a task ever has members who'd do that.
drop policy "Members add files from their task's folder" on public.attachments;
create policy "Members add files from their task's folder" on public.attachments
  for insert to authenticated
  with check (
    uploaded_by = (select auth.uid()) and private.is_task_member(task_id)
    and private.task_of(file_path) = task_id
    and (message_id is null or exists (
      select 1 from public.messages m
      where m.id = message_id and m.task_id = attachments.task_id and m.sender_id = (select auth.uid())
        and m.deleted_at is null)));

-- Reads ---------------------------------------------------------------------------------------

-- A task's chat and files, now with edits, deletes, reactions (who picked each), voice-note
-- lengths, the quoted message's id and whether it was deleted, and when you last read the
-- chat (the "N new messages" line goes above the first message after it). Members only, by the
-- usual rules; others get an empty thread.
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
  ), reactions as (
    -- Per message: each emoji with the people who picked it, in the order first used.
    select message_id, jsonb_agg(jsonb_build_object('emoji', emoji, 'people', people) order by first_at) as list
    from (
      select x.message_id, x.emoji, min(x.created_at) as first_at,
        jsonb_agg(jsonb_build_object('id', p.id, 'full_name', p.full_name) order by x.created_at) as people
      from public.message_reactions x
      join public.messages m on m.id = x.message_id
      join public.profiles p on p.id = x.user_id
      where m.task_id = p_task and m.deleted_at is null
      group by x.message_id, x.emoji
    ) e
    group by message_id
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
        'attachments', coalesce((select jsonb_agg(f.file order by f.created_at) from files f where f.message_id = m.id), '[]'),
        'reactions', coalesce((select x.list from reactions x where x.message_id = m.id), '[]')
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

-- The task list, unchanged except for the latest message: deleted ones are skipped, and it says
-- whether the message is a voice note (a file or voice note has no text).
create or replace function public.task_list(p_bin boolean default false)
returns table (
  id uuid, title text, description text, priority text, status text, start_date date, due_date date,
  tags text[], private boolean, created_at timestamptz, completed_at timestamptz, deleted_at timestamptz,
  update_asked_at timestamptz, created_by jsonb, assignees jsonb, starred boolean, unread int, latest jsonb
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
     order by m.created_at desc limit 1)
  from public.tasks t
  where (t.deleted_at is not null) = coalesce(p_bin, false)
  order by t.created_at desc
  limit 500 -- ponytail: no paging yet; add it when a person can see more than 500 tasks
$$;

-- Access ----------------------------------------------------------------------------------------
-- Replaced functions keep their grants. New ones: the reaction rule runs as the person (it sits
-- in policies); the trigger needs no grant; the app calls the three public ones.

revoke all on function private.can_react(uuid), private.reaction_touch(),
  public.send_message(uuid, uuid, text, uuid, uuid[], jsonb, uuid[]),
  public.edit_message(uuid, text), public.delete_message(uuid)
  from public, anon, authenticated;
grant execute on function private.can_react(uuid) to authenticated;
grant execute on function public.send_message(uuid, uuid, text, uuid, uuid[], jsonb, uuid[]),
  public.edit_message(uuid, text), public.delete_message(uuid)
  to authenticated;
