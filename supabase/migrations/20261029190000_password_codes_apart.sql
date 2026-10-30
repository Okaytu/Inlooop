-- The security review of the password codes (29 Oct 2026; 20261029170000_password_codes.sql):
--   apart by kind      anyone can ask Forgot password for any email, and that replaced a code someone had
--                      just asked for in Profile and used up their 5 an hour. Each kind now has its own.
--   10 wrong a day     each new code started its 5 tries afresh: 25 guesses an hour, about 600 a day.
--                      Now 10 wrong codes in 24 hours stop that kind's codes until the day is out ('day');
--                      a code that works ends the count with the code.
-- save_password_code and check_password_code are copied from 20261029170000_password_codes.sql.

alter table private.password_codes drop constraint password_codes_pkey;
alter table private.password_codes add primary key (user_id, kind);
alter table private.password_codes add column day_start timestamptz, add column day_fails int not null default 0;

-- 'ok', or why not: 'wait' (one went less than a minute ago), 'limit' (5 this hour, or 10 wrong today),
-- 'none' (no such active person: the app says the same to them as for 'ok').
create or replace function public.save_password_code(p_user uuid, p_kind text, p_hash text) returns text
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
  select * into c from private.password_codes where user_id = p_user and kind = p_kind for update;
  if c.user_id is not null and c.sent_at > now() - interval '1 minute' then
    return 'wait';
  end if;
  if c.user_id is not null and ((c.hour_start > now() - interval '1 hour' and c.hour_sends >= 5)
      or (c.day_start > now() - interval '1 day' and c.day_fails >= 10)) then
    return 'limit';
  end if;
  insert into private.password_codes as p (user_id, kind, code_hash, expires_at, tries, sent_at, hour_start, hour_sends)
  values (p_user, p_kind, p_hash, now() + interval '10 minutes', 0, now(), now(), 1)
  on conflict (user_id, kind) do update set
    code_hash = excluded.code_hash,
    expires_at = excluded.expires_at,
    tries = 0,
    sent_at = excluded.sent_at,
    hour_start = case when p.hour_start > now() - interval '1 hour' then p.hour_start else excluded.hour_start end,
    hour_sends = case when p.hour_start > now() - interval '1 hour' then p.hour_sends + 1 else 1 end;
  return 'ok';
end $$;

-- 'ok' (kept until end_password_code, so a password the sign-in service refuses doesn't use it up),
-- 'wrong', 'tries' (5 wrong: send a new one), 'day' (10 wrong today), 'expired', or 'none'.
create or replace function public.check_password_code(p_user uuid, p_kind text, p_hash text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  c private.password_codes;
  t int;
  d int;
begin
  select * into c from private.password_codes where user_id = p_user and kind = p_kind for update;
  if c.user_id is null or not exists (select 1 from public.profiles where id = p_user and deactivated_at is null) then
    return 'none';
  end if;
  if c.day_start > now() - interval '1 day' and c.day_fails >= 10 then
    return 'day';
  end if;
  if c.tries >= 5 then
    return 'tries';
  end if;
  if c.expires_at < now() then
    return 'expired';
  end if;
  if c.code_hash is distinct from p_hash then
    update private.password_codes set
      tries = tries + 1,
      day_fails = case when day_start > now() - interval '1 day' then day_fails + 1 else 1 end,
      day_start = case when day_start > now() - interval '1 day' then day_start else now() end
    where user_id = p_user and kind = p_kind
    returning tries, day_fails into t, d;
    return case when d >= 10 then 'day' when t >= 5 then 'tries' else 'wrong' end;
  end if;
  return 'ok';
end $$;
