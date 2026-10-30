-- Bringing someone back (the owner, 29 Oct 2026): Team › Deactivated › Rejoin, for Top Management. The
-- opposite of deactivate_user:
--   their place    back on their layer, under their manager, when that manager is still active and above
--                  them; otherwise not placed yet (the org chart's tray), keeping their role.
--   their work     what moved to others when they left stays with them (the owner's pick). Their history
--                  was never touched.
--   their sign-in  opened again by the app (lib/data/admin.ts, unblockSignIn), with the password they had.

create function public.reactivate_user(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  p public.profiles;
begin
  if (select private.my_role()) is distinct from 'top_management' then
    raise exception using errcode = '42501', message = 'Only Top Management can bring people back.';
  end if;
  select * into p from public.profiles where id = p_user;
  if p.id is null or p.deactivated_at is null then
    raise exception using errcode = '22023', message = 'This person isn’t deactivated.';
  end if;
  -- Coming back to an activity change only: check_place, which keeps everyone under someone above them,
  -- hears only of changes to managers and layers. So their old place is checked here.
  if p.manager_id is not null and not private.is_above(p.manager_id, p.id) then
    update public.profiles set deactivated_at = null, manager_id = null, level_id = null where id = p_user;
  else
    update public.profiles set deactivated_at = null where id = p_user;
  end if;
end $$;
revoke all on function public.reactivate_user(uuid) from public, anon, authenticated;
grant execute on function public.reactivate_user(uuid) to authenticated;
