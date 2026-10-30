-- Notifications on devices (web push): everything that lands in someone's bell also pops up on each
-- computer or phone where they turned it on (Profile, or the ask in the bell), with the message text.
-- The owner chose every bell kind (18 Oct 2026).
--
--   push_subscriptions  one row per device: the browser's push address and its two keys. Written only
--                       through save_push and remove_push, for the signed-in person. A device saved by
--                       someone else moves to whoever saves it now: one browser, one person.
--   push_notify         after a bell row is written, or a chat row counts up, asks the app to send it
--                       (pg_net, once the transaction commits; nothing if it rolls back). The app's
--                       address and secret sit in private.push_settings, set once per database outside
--                       migrations (README). Without them nothing is sent.
--   push_target         what the app sends for one bell row, and to which devices: the app's server only.
--
-- Plain Postgres apart from pg_net (Supabase). On AWS the trigger tells the app with pg_notify
-- instead (docs/aws-move-plan.md).

-- (Supabase) pg_net: the database calls the app. Skipped with a warning where it isn't available.
do $$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_net') then
    raise warning 'pg_net is not available: bell rows will not pop up on devices.';
    return;
  end if;
  create extension if not exists pg_net with schema extensions;
end $$;

-- Devices -------------------------------------------------------------------------------------------
-- Only the browsers' own push services (Google for Chrome, Edge and Android; Mozilla; Apple; Windows),
-- so the app never posts to any other address someone saved.

create function private.push_address_ok(p_endpoint text, p_p256dh text, p_auth text) returns boolean
language sql immutable set search_path = '' as $$
  select char_length(p_endpoint) <= 1000
    and p_endpoint ~ '^https://([a-z0-9-]+\.)*(googleapis\.com|mozilla\.com|push\.apple\.com|notify\.windows\.com)/'
    and p_p256dh ~ '^[A-Za-z0-9_=-]{80,100}$' -- a P-256 public key, base64url
    and p_auth ~ '^[A-Za-z0-9_=-]{20,30}$' -- 16 random bytes, base64url
$$;

create table public.push_subscriptions (
  endpoint text primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  p256dh text not null,
  auth text not null,
  saved_at timestamptz not null default clock_timestamp(), -- the app saves it again once a visit
  check (private.push_address_ok(endpoint, p256dh, auth))
);
create index on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security; -- no policies: only the functions below

-- Turns notifications on for this device, for you. At most 10 devices each: the longest unseen go.
create function public.save_push(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
begin
  if (select private.my_role()) is null then
    raise exception using errcode = '42501', message = 'Only people in Inloop can turn on notifications.';
  end if;
  if not coalesce(private.push_address_ok(p_endpoint, p_p256dh, p_auth), false) then
    raise exception using errcode = '22023', message = 'This browser can’t get notifications from Inloop.';
  end if;
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth) values (p_endpoint, me, p_p256dh, p_auth)
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, saved_at = clock_timestamp();
  delete from public.push_subscriptions
  where user_id = me and endpoint not in (
    select endpoint from public.push_subscriptions where user_id = me order by saved_at desc limit 10);
end $$;

-- Turns them off for this device (and before signing out). Only your own.
create function public.remove_push(p_endpoint text) returns void
language sql security definer set search_path = '' as $$
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id = (select auth.uid())
$$;

-- Sending ------------------------------------------------------------------------------------------

create table private.push_settings (
  id boolean primary key default true check (id), -- one row
  url text not null check (url ~ '^https?://'), -- the app's /api/push/send
  secret text not null check (char_length(secret) >= 32) -- PUSH_SECRET, as the app has it
);
alter table private.push_settings enable row level security;

-- Only for people with a device, so the rest cost nothing.
create function private.push_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  s private.push_settings;
begin
  if tg_op = 'UPDATE' and new.count <= old.count then
    return null; -- read, or a quoted message edited: nothing new
  end if;
  if not exists (select 1 from public.push_subscriptions where user_id = new.user_id) then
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
create trigger push_notify after insert or update of count on public.notifications
  for each row when (new.read_at is null) execute function private.push_notify();

-- One bell row as a pop-up, and the devices to send it to. Null when there's nothing to send: the row
-- is read or gone, its task is in the bin, its person is deactivated or has no device, or it's a chat
-- row standing back behind a row of its own for the same event, as in the bell
-- (20261018071511_bell.sql). text: the message itself for chat things (an activity line with who did
-- it), a reopen's reason, else the row's preview. Runs as the caller: the app's server key.
create function public.push_target(p_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', n.id, 'kind', n.kind, 'count', n.count, 'created_at', n.created_at,
    'task', jsonb_build_object('id', t.id, 'title', t.title),
    'actor', a.full_name,
    'text', case
      when n.kind in ('message', 'mention', 'reopened') then (
        select case
          when m.deleted_at is not null then null
          when m.kind = 'activity' then split_part(s.full_name, ' ', 1) || ' ' || m.body
          when m.body <> '' then left(m.body, 300)
          when exists (select 1 from public.attachments f where f.message_id = m.id and f.duration_ms is not null) then 'Sent a voice note'
          else 'Sent a file'
        end
        from public.messages m join public.profiles s on s.id = m.sender_id
        where m.id = n.message_id)
      else n.preview
    end,
    'devices', (select jsonb_agg(jsonb_build_object('endpoint', d.endpoint, 'p256dh', d.p256dh, 'auth', d.auth))
      from public.push_subscriptions d where d.user_id = n.user_id))
  from public.notifications n
  join public.tasks t on t.id = n.task_id and t.deleted_at is null
  join public.profiles u on u.id = n.user_id and u.deactivated_at is null
  left join public.profiles a on a.id = n.actor_id
  where n.id = p_id and n.read_at is null
    and exists (select 1 from public.push_subscriptions d where d.user_id = n.user_id)
    and not (n.kind = 'message' and exists (
      select 1 from public.notifications o
      where o.user_id = n.user_id and o.task_id = n.task_id and o.kind <> 'message' and o.created_at = n.created_at))
$$;

-- Access -------------------------------------------------------------------------------------------

revoke all on public.push_subscriptions, private.push_settings from public, anon, authenticated;
revoke all on function private.push_address_ok(text, text, text), private.push_notify(),
  public.save_push(text, text, text), public.remove_push(text), public.push_target(uuid) from public, anon, authenticated;
grant execute on function public.save_push(text, text, text), public.remove_push(text) to authenticated;
grant execute on function public.push_target(uuid) to service_role;
