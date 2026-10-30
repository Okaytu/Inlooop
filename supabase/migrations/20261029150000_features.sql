-- Features each person turns on or off for themselves (the owner, 29 Oct 2026): Profile › Accessibility.
-- Kept on the account, so they follow you to every device. For now one:
--   home_deadlines  the main page shows the deadline runway (overdue, today, tomorrow, in 2 days, the
--                   week) above the task list. Off until turned on.
--
--   profiles.features   your switches as {key: true}; like the chat style, no one else reads it (the
--                       column isn't among those granted to authenticated, 20261018052015).
--   my_features         yours, for the app (getMe).
--   set_feature         turns one of the known ones on or off.

alter table public.profiles add column features jsonb not null default '{}';

create function public.my_features() returns jsonb
language sql stable security definer set search_path = '' as $$
  select p.features from public.profiles p where p.id = (select auth.uid()) and p.deactivated_at is null
$$;

create function public.set_feature(p_key text, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if (select private.my_role()) is null then
    raise exception using errcode = '42501', message = 'Sign in first.';
  end if;
  if p_key is null or p_key not in ('home_deadlines') or p_on is null then
    raise exception using errcode = '22023', message = 'That setting isn’t one Inlooop has.';
  end if;
  update public.profiles set features = case when p_on then features || jsonb_build_object(p_key, true) else features - p_key end
  where id = (select auth.uid());
end $$;

revoke all on function public.my_features(), public.set_feature(text, boolean) from public, anon, authenticated;
grant execute on function public.my_features(), public.set_feature(text, boolean) to authenticated;
