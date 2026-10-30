-- Passwords changed with a 6-digit code that Inlooop emails itself, from Inlooop, in place of Supabase's own
-- email and its sign-in link (the owner, 29 Oct 2026):
--   Forgot password (sign-in page)   the code and the new password on one screen, then signed in
--   Profile › Password               the current password, then the code
-- Either way the person's other devices are signed out. The app makes the code and emails it
-- (lib/data/admin.ts); here it's kept as a hash, never the code, and checked.
--
--   private.password_codes   one waiting code per person: its hash, what it's for, until when (10 minutes),
--                            wrong tries (5 at most), when it was sent and how many went this hour
--   private.password_checks  wrong current passwords typed in Profile: 5 per 15 minutes
--   save_password_code       a new code, for the server only: one a minute and 5 an hour per person,
--                            none for anyone deactivated
--   check_password_code      the server checks one; it stays until the password is saved
--   end_password_code        used up
--   end_all_sessions         the server signs someone out everywhere (Forgot password)
--   check_my_password        the current password of whoever is signed in (Profile)
--
-- end_all_sessions copies end_other_sessions (20261029100000_sessions.sql) without keeping this device.

create table private.password_codes (
  user_id uuid primary key references auth.users (id) on delete cascade,
  kind text not null check (kind in ('reset', 'change')),
  code_hash text not null,
  expires_at timestamptz not null,
  tries int not null default 0,
  sent_at timestamptz not null,
  hour_start timestamptz not null,
  hour_sends int not null
);
create table private.password_checks (
  user_id uuid primary key references auth.users (id) on delete cascade,
  fails int not null,
  since timestamptz not null
);
alter table private.password_codes enable row level security;
alter table private.password_checks enable row level security;
revoke all on private.password_codes, private.password_checks from public, anon, authenticated;

-- 'ok', or why not: 'wait' (one went less than a minute ago), 'limit' (5 this hour), 'none' (no such
-- active person: the app says the same to them as for 'ok').
create function public.save_password_code(p_user uuid, p_kind text, p_hash text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  c private.password_codes;
begin
  if p_kind is null or p_kind not in ('reset', 'change') or p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'That isn’t a code Inlooop makes.';
  end if;
  if not exists (select 1 from public.profiles where id = p_user and deactivated_at is null) then
    return 'none';
  end if;
  select * into c from private.password_codes where user_id = p_user for update;
  if c.user_id is not null and c.sent_at > now() - interval '1 minute' then
    return 'wait';
  end if;
  if c.user_id is not null and c.hour_start > now() - interval '1 hour' and c.hour_sends >= 5 then
    return 'limit';
  end if;
  insert into private.password_codes as p (user_id, kind, code_hash, expires_at, tries, sent_at, hour_start, hour_sends)
  values (p_user, p_kind, p_hash, now() + interval '10 minutes', 0, now(), now(), 1)
  on conflict (user_id) do update set
    kind = excluded.kind,
    code_hash = excluded.code_hash,
    expires_at = excluded.expires_at,
    tries = 0,
    sent_at = excluded.sent_at,
    hour_start = case when p.hour_start > now() - interval '1 hour' then p.hour_start else excluded.hour_start end,
    hour_sends = case when p.hour_start > now() - interval '1 hour' then p.hour_sends + 1 else 1 end;
  return 'ok';
end $$;

-- 'ok' (kept until end_password_code, so a password the sign-in service refuses doesn't use it up),
-- 'wrong', 'tries' (5 wrong: send a new one), 'expired', or 'none' (nothing waiting for this).
create function public.check_password_code(p_user uuid, p_kind text, p_hash text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  c private.password_codes;
begin
  select * into c from private.password_codes where user_id = p_user and kind = p_kind for update;
  if c.user_id is null or not exists (select 1 from public.profiles where id = p_user and deactivated_at is null) then
    return 'none';
  end if;
  if c.tries >= 5 then
    return 'tries';
  end if;
  if c.expires_at < now() then
    return 'expired';
  end if;
  if c.code_hash is distinct from p_hash then
    update private.password_codes set tries = tries + 1 where user_id = p_user;
    return case when c.tries + 1 >= 5 then 'tries' else 'wrong' end;
  end if;
  return 'ok';
end $$;

create function public.end_password_code(p_user uuid) returns void
language sql security definer set search_path = '' as $$
  delete from private.password_codes where user_id = p_user
$$;

create function public.end_all_sessions(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from auth.sessions where user_id = p_user;
  if found then
    perform private.drop_signed_out_push(p_user);
  end if;
end $$;

-- 'ok', 'wrong', or 'locked' (5 wrong in 15 minutes; Forgot password still works). Compared the way the
-- sign-in service stores it (bcrypt), so checking it signs nobody in anywhere.
create function public.check_my_password(p_password text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  f private.password_checks;
  good boolean;
begin
  if me is null then
    raise exception using errcode = '42501', message = 'Sign in first.';
  end if;
  select * into f from private.password_checks where user_id = me for update;
  if f.user_id is not null and f.since > now() - interval '15 minutes' and f.fails >= 5 then
    return 'locked';
  end if;
  -- Only a stored bcrypt hash is compared (crypt refuses anything else, such as an invite's empty one).
  select case when coalesce(u.encrypted_password, '') like '$2_$%'
    then u.encrypted_password = extensions.crypt(coalesce(p_password, ''), u.encrypted_password) else false end
  into good from auth.users u where u.id = me;
  if good then
    delete from private.password_checks where user_id = me;
    return 'ok';
  end if;
  insert into private.password_checks as c (user_id, fails, since) values (me, 1, now())
  on conflict (user_id) do update set
    fails = case when c.since > now() - interval '15 minutes' then c.fails + 1 else 1 end,
    since = case when c.since > now() - interval '15 minutes' then c.since else now() end;
  return 'wrong';
end $$;

revoke all on function public.save_password_code(uuid, text, text), public.check_password_code(uuid, text, text),
  public.end_password_code(uuid), public.end_all_sessions(uuid) from public, anon, authenticated;
grant execute on function public.save_password_code(uuid, text, text), public.check_password_code(uuid, text, text),
  public.end_password_code(uuid), public.end_all_sessions(uuid) to service_role;
revoke all on function public.check_my_password(text) from public, anon, authenticated;
grant execute on function public.check_my_password(text) to authenticated;
