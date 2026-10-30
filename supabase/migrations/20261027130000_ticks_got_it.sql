-- Message ticks, and opening a task counts as Got it (the owner, 27 Oct 2026).
--
--   Ticks. Your own messages carry WhatsApp's ticks: one when sent, two once it has reached everyone
--        else on the task, two in blue once all of them have seen it. Seen is as before: each person's
--        task_reads.last_read_at (mark_task_read, when the chat is on screen). Received is new: when the
--        app last reached each person, kept in private.presence by public.mark_received, for themself
--        only. The app calls it as it loads the bell (every page, and each live change to the bell)
--        and when a pop-up arrives on one of their devices (public/sw.js, app/api/push/received). A
--        message has reached someone once their time is at or after it. task_thread hands each other
--        member's two times (reads) to the people on the task and the owner, who write in it; an
--        update's asker, who only reads, gets none, as task_reads were never theirs.
--   Got it on open. An assignee opening the task (public.saw_task, from the panel) or its chat
--        (mark_task_read) counts as their Got it, while it is waited on (to do or in progress, as the
--        button), the server's time and once (private.new_assignee, unchanged). Activity then says
--        "saw this task"; the button keeps "tapped Got it". Anyone else opening it changes nothing.
--
-- Copied from their newest versions (a later change to any must be carried over here):
--   private.assignee_activity  20261027100000_qa_fixes_3.sql
--   public.task_thread         20261027100000_qa_fixes_3.sql
--   public.mark_task_read      20261016180729_init.sql

-- Received -------------------------------------------------------------------------------------------

-- When the app last reached each person: a page or the bell loaded for them, or a pop-up arrived.
create table private.presence (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  received_at timestamptz not null default now()
);
alter table private.presence enable row level security; -- no policies: definer functions only
revoke all on private.presence from public, anon, authenticated;

-- The app reached you, now. Signed in and active, or nothing happens.
create function public.mark_received() returns void
language sql security definer set search_path = '' as $$
  insert into private.presence (user_id)
  select (select auth.uid()) where (select private.my_role()) is not null
  on conflict (user_id) do update set received_at = now()
$$;
revoke all on function public.mark_received() from public, anon, authenticated;
grant execute on function public.mark_received() to authenticated;

-- As before, and reads: each other member's latest read and the last time the app reached them, for
-- the ticks on your own messages and their Message info. The people on the task and the owner only.
create or replace function public.task_thread(p_task uuid) returns jsonb
language plpgsql stable security definer set search_path = '' set plan_cache_mode = force_custom_plan as $$
declare
  -- The chat's rule, exactly as the rows carry it: on the task, the owner, or an update's asker.
  v_access boolean := private.is_task_member(p_task) or private.is_owner() or private.asked_for_update(p_task);
  -- Who writes in it, and so has messages with ticks: as "Members see who has read" on task_reads.
  v_writes boolean := private.is_task_member(p_task) or private.is_owner();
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
      -- The app before the ticks reads this one.
      'others_read_at', (
        select case when count(r.user_id) = (select count(*) from others) then min(r.last_read_at) end
        from public.task_reads r where r.task_id = p_task and r.user_id in (select m from others) and v_access),
      'reads', coalesce((
        select jsonb_agg(jsonb_build_object('id', o.m, 'read_at', r.last_read_at, 'received_at', p.received_at) order by o.m)
        from others o
        left join public.task_reads r on r.task_id = p_task and r.user_id = o.m
        left join private.presence p on p.user_id = o.m
        where v_writes), '[]'),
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

-- Got it on open ---------------------------------------------------------------------------------------

-- Opening a task given to you: your Got it, if it is still waited on (to do or in progress, as the
-- button). The update is the button's own (its row rule and column grant), so new_assignee stamps the
-- server's time once; the flag tells assignee_activity it was an opening, not a tap.
create function public.saw_task(p_task uuid) returns void
language plpgsql set search_path = '' as $$
begin
  perform set_config('inloop.saw', 'on', true);
  update public.task_assignees set acknowledged_at = now()
  where task_id = p_task and user_id = (select auth.uid()) and acknowledged_at is null
    and exists (select 1 from public.tasks t
      where t.id = p_task and t.status in ('todo', 'in_progress') and t.deleted_at is null);
  perform set_config('inloop.saw', '', true);
end $$;
revoke all on function public.saw_task(uuid) from public, anon, authenticated;
grant execute on function public.saw_task(uuid) to authenticated;

-- As before, and the chat on screen counts as opening the task (saw_task).
create or replace function public.mark_task_read(p_task uuid)
returns void language plpgsql set search_path = '' as $$
begin
  if private.is_task_member(p_task) then
    insert into public.task_reads (task_id, user_id) values (p_task, (select auth.uid()))
    on conflict (task_id, user_id) do update set last_read_at = now();
  end if;
  perform public.saw_task(p_task);
  update public.notifications set read_at = now()
  where user_id = (select auth.uid()) and task_id = p_task and read_at is null;
end $$;

-- As before, and a Got it from opening the task says "saw this task" (saw_task).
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
    insert into public.messages (task_id, sender_id, kind, body) values (new.task_id, new.user_id, 'activity',
      case when current_setting('inloop.saw', true) = 'on' then 'saw this task' else 'tapped Got it' end);
  end if;
  return null;
end $$;
