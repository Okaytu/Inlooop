-- Your own names for your devices (the owner, 29 Oct 2026): "Office laptop" in place of "Chrome on Mac"
-- in Profile's Where you're signed in, so two sign-ins on the same kind of device can be told apart.
--
--   private.session_names  one name per sign-in, for its owner only. No foreign key to auth.sessions:
--                          Supabase's own sign-outs delete sign-ins, and they shouldn't depend on a
--                          table of ours. A name whose sign-in is gone is never shown, and goes the
--                          next time its owner names a device.
--   name_session           names one of your sign-ins (this device included), up to 40 characters; an
--                          empty name puts back the browser's.
--   my_sessions            as before, with each sign-in's name (null: none given). Its row gains a
--                          column, so it is made again.
--
-- Copied from its newest version (a later change must be carried over here):
--   public.my_sessions   20261029100000_sessions.sql

create table private.session_names (
  session_id uuid primary key, -- auth.sessions.id
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40)
);
alter table private.session_names enable row level security; -- no policies: only the functions below
revoke all on private.session_names from public, anon, authenticated;

drop function public.my_sessions();
create function public.my_sessions()
returns table (id uuid, created_at timestamptz, active_at timestamptz, user_agent text, current boolean, name text)
language sql stable security definer set search_path = '' as $$
  select s.id, s.created_at,
    greatest(s.refreshed_at at time zone 'UTC', s.updated_at, s.created_at), -- refreshed_at is UTC without a zone
    s.user_agent, s.id is not distinct from private.my_session(),
    (select n.name from private.session_names n where n.session_id = s.id and n.user_id = s.user_id)
  from auth.sessions s
  where s.user_id = (select auth.uid())
  -- This device first (it is in use now), then the latest used.
  order by s.id is not distinct from private.my_session() desc, 3 desc nulls last
$$;

create function public.name_session(p_id uuid, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  v_name text := nullif(btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), '');
begin
  if me is null then
    raise exception using errcode = '42501', message = 'Sign in first.';
  end if;
  if not exists (select 1 from auth.sessions where id = p_id and user_id = me) then
    raise exception using errcode = '22023', message = 'That device isn’t signed in any more. Reload the page.';
  end if;
  if char_length(v_name) > 40 then
    raise exception using errcode = '22023', message = 'Give the device a name of up to 40 characters.';
  end if;
  -- Names of devices since signed out go first.
  delete from private.session_names n
  where n.user_id = me and not exists (select 1 from auth.sessions s where s.id = n.session_id);
  if v_name is null then
    delete from private.session_names where session_id = p_id and user_id = me;
  else
    insert into private.session_names (session_id, user_id, name) values (p_id, me, v_name)
    on conflict (session_id) do update set name = excluded.name;
  end if;
end $$;

revoke all on function public.my_sessions(), public.name_session(uuid, text) from public, anon, authenticated;
grant execute on function public.my_sessions(), public.name_session(uuid, text) to authenticated;
