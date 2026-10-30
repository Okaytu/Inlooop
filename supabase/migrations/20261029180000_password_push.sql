-- Saving a password through the sign-in service signs devices out by itself: every one when the server
-- saves it (Forgot password), every other one when the person does (Profile › Password). Their sign-ins
-- were gone before end_all_sessions looked, so it found none, and those devices' pop-ups stayed. Now
-- they go whatever is found (end_all_sessions copied from 20261029170000_password_codes.sql), and
-- forget_signed_out_devices does it after a change in Profile. Both for the server only.

create or replace function public.end_all_sessions(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from auth.sessions where user_id = p_user;
  perform private.drop_signed_out_push(p_user);
end $$;

create function public.forget_signed_out_devices(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.drop_signed_out_push(p_user);
end $$;

revoke all on function public.forget_signed_out_devices(uuid) from public, anon, authenticated;
grant execute on function public.forget_signed_out_devices(uuid) to service_role;
