-- The person who asked for an update reads the answer (H010; the owner, 26 Oct 2026: "send him the
-- reply"). A manager above the people on a task, or anyone else who can see it, may ask for an update
-- (public.ask_for_update). Until now the chat stayed private to the people on the task, so the reply he
-- asked for never reached him: he only saw that someone had written. From here on, having asked for an
-- update on a task also lets him READ that task's chat.
--
-- Reading only. He is not on the task and nothing here makes him so:
--   he cannot post, reply, edit, delete, attach or tick anything (every write still asks
--   private.is_task_member or the owner);
--   he cannot change, extend, reopen or bin the task (the creator's, unchanged);
--   he is not notified as the people on it are, and he leaves no "Seen" behind: private.task_members,
--   public.mark_task_read and every notification fan-out are untouched.
-- The record of who asked is the history that already exists: private.task_events, kind 'update_asked',
-- actor_id (20261023173601_history_extend_alerts.sql). No new table.
-- Access follows the org chart as it always did: the reading stops if he stops being able to see the
-- task at all (private.can_see_task: deactivated, moved off the team, or the task binned).
--
-- Files too: an update is often answered with a photo of the site or a scanned challan, so the asker
-- reads the task's attachments and their stored objects as well. Uploading stays the members'.
-- Not widened: public.task_reads (who has read the chat is about the people doing the work), and the
-- bell. His Deadlines card already shows that someone wrote in the chat (public.team_dashboard), and
-- that chat now opens and reads — enough. A bell row of his own for every reply would mean a second
-- fan-out in private.message_notify, and it would have to decide when an ask stops counting (nothing
-- today ends one), so it is left for the owner to ask for.
--
-- The owner (private.is_owner, 20261024110016_owner_powers.sql) keeps exactly the reach they had.
-- Copied from their newest versions (a later change to either of them must be carried over here):
--   public.task_thread  20261026110000_fast_reads.sql:103-163
--   public.task_list    20261024121500_fast_task_list.sql:56-110
--
-- The screens are the other half of this fix, and not in this change: components/MainScreen.tsx and
-- components/TaskSidebar.tsx still open a chat only for the people on the task, so the asker is told
-- it is private and shown nothing. public.task_list now hands them asked_by_me to read it with.

-- Whether the caller asked for an update on this task and can still see it.
create function private.asked_for_update(p_task uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.task_events e
    where e.task_id = p_task and e.kind = 'update_asked' and e.actor_id = (select auth.uid()))
    and private.can_see_task(p_task)
$$;

-- On messages a bare call, not (select …): Postgres refuses a rule on messages with a subquery while it
-- is applying one (20261024110016_owner_powers.sql).
alter policy "Members read the chat" on public.messages
  using (private.is_task_member(task_id) or private.is_owner() or private.asked_for_update(task_id));
alter policy "Members see the files" on public.attachments
  using (private.is_task_member(task_id) or (select private.is_owner()) or private.asked_for_update(task_id));
alter policy "Inloop: task members read files" on storage.objects
  using (
    bucket_id = 'attachments' and (private.is_task_member(private.task_of(name)) or (select private.is_owner())
      or private.asked_for_update(private.task_of(name)))
    and created_at >= (select t.created_at from public.tasks t where t.id = private.task_of(name)));

-- The chat read, with the same rule: on the task, the owner, or the person who asked for an update. He
-- has never read it, so it opens at the end with no "new messages" line, as the owner's does.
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
        case when v_access and not private.is_task_member(p_task) then now() end)
    )
  );
end $$;

-- The list says so too -----------------------------------------------------------------------------

-- A screen can't work out who asked (the ask is history, not a field on the task), so the list it
-- already loads carries the flag: asked_by_me, beside latest, which is likewise only for some of its
-- readers (lib/types.ts Task). The screens then read the chat, the files and the activity with
-- "on the task or asked", and keep "on the task" for everything that writes.
-- Otherwise exactly as it was. Copied from its newest version (a later change to it must be carried
-- over here): public.task_list 20261024121500_fast_task_list.sql:56-110.
drop function public.task_list(boolean); -- the row gains a column, so it can't be replaced in place
create function public.task_list(p_bin boolean default false)
returns table (
  id uuid, title text, description text, priority text, status text, start_date date, due_date date,
  tags text[], private boolean, created_at timestamptz, completed_at timestamptz, deleted_at timestamptz,
  update_asked_at timestamptz, created_by jsonb, assignees jsonb, starred boolean, unread int, latest jsonb,
  asked_by_me boolean, checklist jsonb, progress jsonb, logged jsonb
)
language sql stable security definer set search_path = '' as $$
  with t as materialized (
    select t.*, v.member from public.tasks t join private.visible_tasks() v on v.id = t.id
    where (t.deleted_at is not null) = coalesce(p_bin, false)
    order by t.created_at desc
    limit 500 -- ponytail: no paging yet; add it when a person can see more than 500 tasks
  )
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
      where n.task_id = t.id and n.user_id = (select auth.uid()) and n.kind = 'message' and n.read_at is null
        and t.deleted_at is null), 0),
    -- The chat's latest line: the people on the task, and the owner (20261024110016_owner_powers.sql).
    case when t.member or (select private.is_owner()) then
      (select jsonb_build_object('sender', split_part(p.full_name, ' ', 1), 'body', left(m.body, 140), 'at', m.created_at,
         'voice', exists (select 1 from public.attachments a where a.message_id = m.id and a.duration_ms is not null
           and (private.is_task_member(a.task_id) or (select private.is_owner()))))
       from public.messages m join public.profiles p on p.id = m.sender_id
       where m.task_id = t.id and m.kind = 'text' and m.deleted_at is null
       order by m.created_at desc limit 1)
    end,
    -- You asked for an update on this task, so you read its chat and its files (H010 above). The
    -- visibility half of private.asked_for_update is already done: every row here comes from
    -- private.visible_tasks. Asking the whole rule per task would put private.can_see_task back in
    -- the per-row path this read was written to get out of.
    exists (select 1 from private.task_events e
      where e.task_id = t.id and e.kind = 'update_asked' and e.actor_id = (select auth.uid())),
    coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'note', c.note, 'due_date', c.due_date,
        'done', c.done_at is not null,
        'assignee', case when p.id is not null
          then jsonb_build_object('id', p.id, 'full_name', p.full_name, 'avatar_path', p.avatar_path) end)
        order by c.created_at)
      from public.checklist_items c left join public.profiles p on p.id = c.assignee_id
      where c.task_id = t.id and (t.member or (select private.is_owner()))), '[]'),
    (select jsonb_build_object('done', count(c.done_at), 'total', count(*)) from public.checklist_items c where c.task_id = t.id),
    (select jsonb_build_object('total_min', coalesce(sum(e.minutes), 0),
       'mine_min', coalesce(sum(e.minutes) filter (where e.user_id = (select auth.uid())), 0),
       'running_since', min(e.started_at) filter (where e.user_id = (select auth.uid()) and e.minutes is null))
     from public.time_entries e where e.task_id = t.id)
  from t
  order by t.created_at desc
$$;

-- Access -------------------------------------------------------------------------------------------

-- As private.is_owner (20261024110016_owner_powers.sql): the row rules call it, so signed-in people need
-- it, and nobody else.
revoke all on function private.asked_for_update(uuid) from public, anon, authenticated;
grant execute on function private.asked_for_update(uuid) to authenticated;

-- task_list was made again, so it gets its grant back.
revoke all on function public.task_list(boolean) from public, anon, authenticated;
grant execute on function public.task_list(boolean) to authenticated;
