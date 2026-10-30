-- People: profile photos, leave, and each person's workload for the Team page and the
-- assign list.

alter table public.profiles
  add column avatar_path text, -- {user id}/{random}.jpg in the public "avatars" bucket
  add column away_until date;  -- on leave until this day (included); a past date means back

-- Your own photo only. The storage policy below already checks that you uploaded the file
-- into your own folder; this keeps the profile pointing at your folder too.
create function public.set_my_avatar(p_path text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if (select private.my_role()) is null
     or (p_path is not null and split_part(p_path, '/', 1) <> (select auth.uid())::text) then
    raise exception using errcode = '42501', message = 'You can only change your own photo.';
  end if;
  update public.profiles set avatar_path = p_path where id = (select auth.uid());
end $$;

-- Leave is set by the person, their manager or Top Management.
create function public.set_away(p_person uuid, p_until date) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not (
    (p_person = (select auth.uid()) and (select private.my_role()) is not null)
    or (select private.my_role()) = 'top_management'
    or ((select private.my_role()) = 'manager'
        and exists (select 1 from public.profiles where id = p_person and manager_id = (select auth.uid())))
  ) then
    raise exception using errcode = '42501', message = 'You can set leave for yourself and the people who report to you.';
  end if;
  update public.profiles set away_until = p_until where id = p_person;
end $$;

-- Everyone, with their open, created and late work, counted over the tasks you can see
-- (all of them for Top Management). Runs as the caller, so the usual rules apply.
create function public.people()
returns table (
  id uuid, full_name text, email text, role text, manager_id uuid, avatar_path text, away_until date,
  joined_at timestamptz, deactivated_at timestamptz, open_assigned int, open_created int, late int
)
language sql stable set search_path = '' as $$
  select p.id, p.full_name, p.email, p.role, p.manager_id, p.avatar_path, p.away_until, p.joined_at, p.deactivated_at,
    (select count(*)::int from public.task_assignees a join public.tasks t on t.id = a.task_id
      where a.user_id = p.id and t.status <> 'done'),
    (select count(*)::int from public.tasks t where t.created_by = p.id and t.status <> 'done'),
    (select count(*)::int from public.task_assignees a join public.tasks t on t.id = a.task_id
      where a.user_id = p.id and t.status <> 'done' and t.due_date < (now() at time zone 'Asia/Kolkata')::date)
  from public.profiles p
  order by p.full_name
$$;

revoke all on function public.set_my_avatar(text), public.set_away(uuid, date), public.people()
  from public, anon, authenticated;
grant execute on function public.set_my_avatar(text), public.set_away(uuid, date), public.people()
  to authenticated;

-- Profile photos (Supabase Storage) ------------------------------------------------
-- A public bucket: photos load fast and cache well. File names are random, and people can
-- add, list and remove files only in their own folder. Task files stay in the private bucket.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 1048576, array['image/jpeg'])
on conflict (id) do nothing;

create policy "Inloop: people add their own photo" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars' and split_part(name, '/', 1) = (select auth.uid())::text
    and (select private.my_role()) is not null);
create policy "Inloop: people see their own photo files" on storage.objects
  for select to authenticated
  using (bucket_id = 'avatars' and split_part(name, '/', 1) = (select auth.uid())::text);
create policy "Inloop: people remove their own photo" on storage.objects
  for delete to authenticated
  using (bucket_id = 'avatars' and split_part(name, '/', 1) = (select auth.uid())::text);
