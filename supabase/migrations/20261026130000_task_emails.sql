-- Email for a new task, chosen by whoever gives it (the owner, 26 Oct 2026): a tick on New task sends each
-- assignee an email, and anyone added to a task through its chat (@) is emailed automatically. There is no
-- setting on the receiving side.
-- The bell row already says it all, so the email rides the same trigger as the pop-up: the 'assigned' row
-- now records whether an email was asked for (notifications.email, set from a transaction setting that
-- create_task_emailed and send_message switch on around the insert), push_notify fires for such a row
-- even when the person has no device, and push_target hands the app what the email needs (their address,
-- the task's date and priority, who else is on it). The app, not the database, sends it
-- (app/api/push/send/route.ts), and never to the test company's addresses.
--
-- Copied from their newest versions (a later change to any must be carried over here):
--   private.push_notify       20261018133307_push.sql:83-103
--   public.push_target        20261024104641_activity_wording.sql:130-164
--   private.assignee_activity 20261026120100_handover_day_timer.sql
--   public.send_message       20261024110016_owner_powers.sql:92-141
--   public.create_task        20261017091617_new_task_review_fixes.sql (called, not copied)

alter table public.notifications add column email boolean not null default false;

-- New task, with the email tick: the same as create_task, with the flag on while it runs.
create function public.create_task_emailed(p_id uuid, p_title text, p_description text, p_priority text,
  p_due_date date, p_assignees uuid[], p_start_date date default null, p_tags text[] default '{}',
  p_private boolean default false)
returns void language plpgsql set search_path = '' as $$
begin
  perform set_config('inloop.email', 'on', true);
  perform public.create_task(p_id, p_title, p_description, p_priority, p_due_date, p_assignees, p_start_date, p_tags, p_private);
  perform set_config('inloop.email', '', true);
end $$;
revoke all on function public.create_task_emailed(uuid, text, text, text, date, uuid[], date, text[], boolean) from public, anon;
grant execute on function public.create_task_emailed(uuid, text, text, text, date, uuid[], date, text[], boolean) to authenticated;

create or replace function private.push_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  s private.push_settings;
begin
  if tg_op = 'UPDATE' and new.count <= old.count then
    return null; -- read, or a quoted message edited: nothing new
  end if;
  if not exists (select 1 from public.push_subscriptions where user_id = new.user_id)
    and not (new.email and new.kind = 'assigned') then
    return null;
  end if;
  select * into s from private.push_settings;
  if s.url is null or to_regnamespace('net') is null then
    return null;
  end if;
  perform net.http_post(
    url := s.url,
    body := jsonb_build_object('id', new.id),
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || s.secret),
    timeout_milliseconds := 15000);
  return null;
end $$;

create or replace function private.assignee_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  who text := (select full_name from public.profiles where id = coalesce(new.user_id, old.user_id));
begin
  if tg_op = 'INSERT' then
    if new.user_id is distinct from me then
      insert into public.notifications (user_id, task_id, kind, actor_id, email)
      values (new.user_id, new.task_id, 'assigned', me, coalesce(current_setting('inloop.email', true), '') = 'on');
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
    -- Someone added through the chat is told by email as well (the owner, 26 Oct): this flag reaches the
    -- assigned row private.assignee_activity writes for them, and is cleared straight after.
    perform set_config('inloop.email', 'on', true);
    insert into public.task_assignees (task_id, user_id)
    select distinct p_task, a from unnest(p_add) a
    where a <> (select auth.uid())
      and not exists (select 1 from public.task_assignees where task_id = p_task and user_id = a)
    on conflict do nothing; -- the same send twice at once
    perform set_config('inloop.email', '', true);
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
