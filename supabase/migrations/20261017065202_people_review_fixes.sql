-- Fixes from the Phase 4 review.

-- Photo paths may only have the shape the app writes: {your id}/{random id}.jpg. Anything else
-- could break out of the CSS url() the photo is shown with, or point at other files.
update public.profiles set avatar_path = null
where avatar_path is not null and avatar_path !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$';
alter table public.profiles add constraint profiles_avatar_path_shape
  check (avatar_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$');

-- "Joined" now means "has set a password", not "opened the invite link": someone can open the
-- link and leave, and Top Management must still be able to send them a fresh one.
drop trigger on_auth_user_confirmed on auth.users;

create or replace function private.on_auth_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- Accounts made already confirmed (the first Top Management account, from the dashboard)
  -- have a password, so they count as joined straight away.
  insert into public.profiles (id, email, full_name, joined_at)
  values (new.id, new.email,
    left(coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), split_part(new.email, '@', 1)), 100),
    case when new.email_confirmed_at is not null then now() end);
  return null;
end $$;

-- Called right after someone saves their password.
create function public.mark_joined() returns void
language sql security definer set search_path = '' as $$
  update public.profiles set joined_at = coalesce(joined_at, now())
  where id = (select auth.uid()) and deactivated_at is null
$$;
revoke all on function public.mark_joined() from public, anon, authenticated;
grant execute on function public.mark_joined() to authenticated;
