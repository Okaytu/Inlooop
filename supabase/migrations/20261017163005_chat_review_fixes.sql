-- Fixes from the Phase 7a review.

-- 1. A reply must answer a message in the same chat also when a message goes straight into the
-- table (the Data API), not only through send_message. Otherwise one chat could quote another
-- chat's message under its sender's name. messages.* is the new row: a bare reply_to_id inside the
-- subquery would mean r's.
drop policy "Members post as themselves" on public.messages;
create policy "Members post as themselves" on public.messages
  for insert to authenticated
  with check (sender_id = (select auth.uid()) and private.is_task_member(task_id)
    and (reply_to_id is null or exists (
      select 1 from public.messages r where r.id = messages.reply_to_id and r.task_id = messages.task_id)));

-- 2. Files stored for a message that never sent go when its sender taps Delete: uploaders may
-- remove their own files while nothing lists them. Listed files stay the creator's to delete.
create function private.is_listed(p_path text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.attachments where file_path = p_path)
$$;
revoke all on function private.is_listed(text) from public, anon, authenticated;
grant execute on function private.is_listed(text) to authenticated;
create policy "Inloop: uploaders remove their unsent files" on storage.objects
  for delete to authenticated
  using (bucket_id = 'attachments' and owner_id = (select auth.uid())::text and not private.is_listed(name));
