-- Pop-ups show who they're from, task first (owner, 18 Oct 2026): push_target also gives the actor's
-- photo, and whether its text is their words or what they did.
-- Rebuilt from 20261018133307_push.sql; replacing it keeps its grants (the app's server key only).

-- One bell row as a pop-up, and the devices to send it to. Null when there's nothing to send: the row
-- is read or gone, its task is in the bin, its person is deactivated or has no device, or it's a chat
-- row standing back behind a row of its own for the same event, as in the bell
-- (20261018071511_bell.sql). text: for chat things the message, or what the actor did ("changed the
-- status to In progress", "sent a file"); a reopen's reason; else the row's preview. said: text is
-- someone's own words ("Ravi: …") rather than what they did ("Ravi sent a file"). actor_photo: the
-- pop-up's picture. Runs as the caller: the app's server key.
create or replace function public.push_target(p_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', n.id, 'kind', n.kind, 'count', n.count, 'created_at', n.created_at,
    'task', jsonb_build_object('id', t.id, 'title', t.title),
    'actor', a.full_name,
    'actor_photo', a.avatar_path, -- in the public avatars bucket
    'text', case when n.kind in ('message', 'mention', 'reopened') then x.text else n.preview end,
    'said', coalesce(x.said, false),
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
      m.kind = 'text' and m.body <> '' as said
    from public.messages m
    where m.id = n.message_id and n.kind in ('message', 'mention', 'reopened')
  ) x on true
  where n.id = p_id and n.read_at is null
    and exists (select 1 from public.push_subscriptions d where d.user_id = n.user_id)
    and not (n.kind = 'message' and exists (
      select 1 from public.notifications o
      where o.user_id = n.user_id and o.task_id = n.task_id and o.kind <> 'message' and o.created_at = n.created_at))
$$;
