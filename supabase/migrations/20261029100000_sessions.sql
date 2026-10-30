-- Where you're signed in (the owner, 29 Oct 2026): Profile lists every device signed in to your account,
-- the latest used first, and signs any other one out, or all of them at once.
--
--   my_sessions         your sign-ins, as Supabase keeps them (auth.sessions): when each began, when it was
--                       last used (its token's latest refresh, so within the hour), its browser, and which
--                       is this device. Not the network address: the owner wants plain words.
--   end_session         signs one of your other devices out: its sign-in goes, its refresh tokens with it
--                       (Supabase's own foreign key, on delete cascade), and its pop-ups. This device signs
--                       out with Sign out instead. Someone else's sign-in, or one already gone: nothing.
--   end_other_sessions  the same for every device but this one.
--   session_alive       whether this device's sign-in is still there. The app checks access tokens itself
--                       (getClaims), so a token whose sign-in was ended keeps checking out until it expires
--                       (an hour at most); getMe asks this alongside its other reads, so a signed-out device
--                       lands on the sign-in page at its next page or change.
--   push_subscriptions  each device's pop-ups now keep the sign-in that turned them on (session_id), and go
--                       when it is ended. Ending one of your devices also takes any of your pop-ups whose
--                       sign-in is gone or unknown (devices saved before this): the devices still signed in
--                       save theirs again at their next visit (lib/push.ts, keepPush).
--   save_push           records this device's sign-in, and refuses one that was ended, so a signed-out
--                       device can't take your pop-ups back with the token it still holds.
--
-- Copied from its newest version (a later change must be carried over here):
--   public.save_push   20261018133307_push.sql (its two messages now say Inlooop)

alter table public.push_subscriptions add column session_id uuid; -- auth.sessions.id; null: saved before 29 Oct 2026

-- This device's sign-in: the session_id in the caller's access token (null for a token without one).
create function private.my_session() returns uuid
language sql stable set search_path = '' as $$
  select (auth.jwt() ->> 'session_id')::uuid
$$;

-- Your pop-ups whose sign-in is gone, or was never known, go. After ending a sign-in.
create function private.drop_signed_out_push(p_me uuid) returns void
language sql security definer set search_path = '' as $$
  delete from public.push_subscriptions d
  where d.user_id = p_me and not exists (select 1 from auth.sessions s where s.id = d.session_id and s.user_id = p_me)
$$;

-- Sign-ins -------------------------------------------------------------------------------------------

create function public.my_sessions()
returns table (id uuid, created_at timestamptz, active_at timestamptz, user_agent text, current boolean)
language sql stable security definer set search_path = '' as $$
  select s.id, s.created_at,
    greatest(s.refreshed_at at time zone 'UTC', s.updated_at, s.created_at), -- refreshed_at is UTC without a zone
    s.user_agent, s.id is not distinct from private.my_session()
  from auth.sessions s
  where s.user_id = (select auth.uid())
  -- This device first (it is in use now), then the latest used.
  order by s.id is not distinct from private.my_session() desc, 3 desc nulls last
$$;

create function public.session_alive() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from auth.sessions s where s.id = private.my_session() and s.user_id = (select auth.uid()))
$$;

create function public.end_session(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
begin
  if me is null then
    raise exception using errcode = '42501', message = 'Sign in first.';
  end if;
  if p_id is not distinct from private.my_session() then
    raise exception using errcode = '22023', message = 'That’s this device. Use Sign out to leave here.';
  end if;
  delete from auth.sessions where id = p_id and user_id = me;
  if found then
    perform private.drop_signed_out_push(me);
  end if;
end $$;

create function public.end_other_sessions() returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  here uuid := private.my_session();
begin
  if me is null or here is null then
    raise exception using errcode = '42501', message = 'Sign in first.';
  end if;
  delete from auth.sessions where user_id = me and id <> here;
  if found then
    perform private.drop_signed_out_push(me);
  end if;
end $$;

-- Pop-ups --------------------------------------------------------------------------------------------

-- Turns notifications on for this device, for you. At most 10 devices each: the longest unseen go.
create or replace function public.save_push(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  here uuid := private.my_session();
begin
  if (select private.my_role()) is null then
    raise exception using errcode = '42501', message = 'Only people in Inlooop can turn on notifications.';
  end if;
  if here is not null and not (select public.session_alive()) then
    raise exception using errcode = '42501', message = 'You were signed out on this device. Sign in again.';
  end if;
  if not coalesce(private.push_address_ok(p_endpoint, p_p256dh, p_auth), false) then
    raise exception using errcode = '22023', message = 'This browser can’t get notifications from Inlooop.';
  end if;
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth, session_id) values (p_endpoint, me, p_p256dh, p_auth, here)
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, session_id = excluded.session_id,
      saved_at = clock_timestamp();
  delete from public.push_subscriptions
  where user_id = me and endpoint not in (
    select endpoint from public.push_subscriptions where user_id = me order by saved_at desc limit 10);
end $$;

-- Access ---------------------------------------------------------------------------------------------

revoke all on function private.my_session(), private.drop_signed_out_push(uuid), public.my_sessions(),
  public.session_alive(), public.end_session(uuid), public.end_other_sessions() from public, anon, authenticated;
grant execute on function public.my_sessions(), public.session_alive(), public.end_session(uuid),
  public.end_other_sessions() to authenticated;
