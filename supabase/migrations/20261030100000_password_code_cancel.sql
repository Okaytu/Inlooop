-- A code whose email couldn't be sent (Gmail refused Inlooop's sign-in, 30 Oct 2026) is cancelled, not
-- deleted: deleting it also wiped the hour's and the day's counts, the 10-wrong-a-day stop among them,
-- and the other kind's code. cancel_password_code voids only this kind's code and lifts the minute's wait,
-- so asking again works at once; every count stays. For the server only.

create function public.cancel_password_code(p_user uuid, p_kind text) returns void
language sql security definer set search_path = '' as $$
  update private.password_codes
  set code_hash = 'cancelled', expires_at = now() - interval '1 second', sent_at = now() - interval '1 minute'
  where user_id = p_user and kind = p_kind
$$;

revoke all on function public.cancel_password_code(uuid, text) from public, anon, authenticated;
grant execute on function public.cancel_password_code(uuid, text) to service_role;
