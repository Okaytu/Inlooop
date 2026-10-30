-- Inloop: tables, access rules and automatic actions (docs/system-design.md §4–9).
--
-- Rules enforced here, not just in the UI:
--   * Top Management sees every task. Everyone sees tasks they created or are assigned to.
--     Managers also see tasks assigned to their direct reports.
--   * Chat, files and read receipts belong to the task's creator and assignees only.
--   * You can assign yourself. Top Management can assign any manager or employee;
--     a manager can assign the people who report to them.
--   * The creator edits and deletes. Assignees move the status and tap "Got it";
--     their "done" goes back to the creator as "in review".
--   * A deactivated person can read nothing, even with a session that is still valid.
--
-- Plain Postgres throughout. The Supabase-specific parts are auth.uid() and the
-- auth.users triggers, the storage bucket and its policies, the realtime publication
-- and pg_cron; each is marked "(Supabase)".

-- Helpers and trigger functions live here. The Data API only exposes `public`.
create schema private;

-- Tables ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null check (char_length(full_name) between 1 and 100),
  email text not null,
  role text not null default 'employee' check (role in ('employee', 'manager', 'top_management')),
  manager_id uuid references public.profiles (id) on delete set null,
  joined_at timestamptz, -- null until they accept their invite
  deactivated_at timestamptz,
  created_at timestamptz not null default now()
);
create index on public.profiles (manager_id);

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(trim(title)) between 1 and 200),
  description text not null default '' check (char_length(description) <= 10000),
  priority text not null default 'medium' check (priority in ('low', 'medium', 'high')),
  status text not null default 'todo' check (status in ('todo', 'in_progress', 'in_review', 'done')),
  due_date date,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);
create index on public.tasks (created_by);

create table public.task_assignees (
  task_id uuid not null references public.tasks (id) on delete cascade,
  user_id uuid not null references public.profiles (id),
  acknowledged_at timestamptz, -- "Got it"
  created_at timestamptz not null default now(),
  primary key (task_id, user_id)
);
create index on public.task_assignees (user_id, task_id);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks (id) on delete cascade,
  sender_id uuid not null references public.profiles (id),
  kind text not null default 'text' check (kind in ('text', 'activity')),
  body text not null default '' check (char_length(body) <= 4000),
  reply_to_id uuid references public.messages (id) on delete set null,
  mentions uuid[] not null default '{}',
  created_at timestamptz not null default now()
);
create index on public.messages (task_id, created_at);

create table public.attachments (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks (id) on delete cascade,
  message_id uuid references public.messages (id) on delete cascade, -- null: added with the task
  uploaded_by uuid not null references public.profiles (id),
  file_name text not null check (char_length(file_name) between 1 and 255),
  file_path text not null unique, -- {task_id}/{uuid}/{file name} in the attachments bucket
  mime_type text not null,
  size bigint not null check (size between 0 and 26214400), -- 25 MB, as MAX_UPLOAD_MB and the bucket
  created_at timestamptz not null default now()
);
create index on public.attachments (task_id);
create index on public.attachments (message_id);

create table public.task_reads (
  task_id uuid not null references public.tasks (id) on delete cascade,
  user_id uuid not null references public.profiles (id),
  last_read_at timestamptz not null default now(),
  primary key (task_id, user_id)
);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  task_id uuid not null references public.tasks (id) on delete cascade,
  kind text not null check (kind in ('assigned', 'message', 'mention', 'due_soon')),
  actor_id uuid references public.profiles (id) on delete set null,
  preview text,
  count int not null default 1,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index on public.notifications (user_id, created_at desc);
-- New chat activity collapses into one unread row per person and task (also the card's badge).
create unique index notifications_unread_chat on public.notifications (user_id, task_id)
  where kind = 'message' and read_at is null;

-- Rule helpers ---------------------------------------------------------------------
-- Security definer so policies can look at rows the caller can't read themselves.

-- The caller's role, or null when they are deactivated (so every rule below fails).
create function private.my_role() returns text
language sql stable security definer set search_path = '' as $$
  select role from public.profiles where id = (select auth.uid()) and deactivated_at is null
$$;

create function private.is_task_creator(p_task uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select (select private.my_role()) is not null
    and exists (select 1 from public.tasks where id = p_task and created_by = (select auth.uid()))
$$;

-- Creator or assignee: the people in the task's chat and files.
create function private.is_task_member(p_task uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select (select private.my_role()) is not null and (
    exists (select 1 from public.tasks where id = p_task and created_by = (select auth.uid()))
    or exists (select 1 from public.task_assignees where task_id = p_task and user_id = (select auth.uid())))
$$;

create function private.can_see_task(p_task uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case (select private.my_role())
    when 'top_management' then true
    when 'manager' then private.is_task_member(p_task) or exists (
      select 1 from public.task_assignees a join public.profiles p on p.id = a.user_id
      where a.task_id = p_task and p.manager_id = (select auth.uid()))
    when 'employee' then private.is_task_member(p_task)
    else false
  end
$$;

-- The rank rule (check_rank below) keeps chains to employee → manager → Top Management,
-- so a manager's reporting chain is their direct reports.
create function private.can_assign(p_person uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
    where p.id = p_person and p.deactivated_at is null and (
      p.id = (select auth.uid())
      or (p.role <> 'top_management' and (select private.my_role()) = 'top_management')
      or (p.manager_id = (select auth.uid()) and (select private.my_role()) = 'manager')))
$$;

-- The task a stored file belongs to: the first folder of its path, when that is a task id.
create function private.task_of(p_path text) returns uuid
language sql immutable set search_path = '' as $$
  select case when split_part(p_path, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then split_part(p_path, '/', 1)::uuid end
$$;

-- Active creator and assignees of a task (for notifications).
create function private.task_members(p_task uuid) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select m.id from (
    select created_by as id from public.tasks where id = p_task
    union
    select user_id from public.task_assignees where task_id = p_task
  ) m join public.profiles p on p.id = m.id
  where p.deactivated_at is null
$$;

create function private.rank(p_role text) returns int
language sql immutable set search_path = '' as $$
  select array_position(array['employee', 'manager', 'top_management'], p_role)
$$;

-- Automatic actions ----------------------------------------------------------------
-- Triggers, so no write path can skip them.

-- Every account gets a profile: an employee with no manager, until Top Management sets
-- their place. The role never comes from sign-up data. (Supabase: auth.users)
create function private.on_auth_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    insert into public.profiles (id, email, full_name, joined_at)
    values (new.id, new.email,
      left(coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), split_part(new.email, '@', 1)), 100),
      case when new.email_confirmed_at is not null then now() end);
  else
    update public.profiles set joined_at = now() where id = new.id and joined_at is null;
  end if;
  return null;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.on_auth_user();
-- Accepting the invite confirms the email.
create trigger on_auth_user_confirmed after update of email_confirmed_at on auth.users
  for each row when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
  execute function private.on_auth_user();

-- A manager must be active and rank above the person: employees report to a manager or
-- Top Management, managers to Top Management, Top Management to no one. No loops possible.
create function private.check_rank() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.role = 'top_management' then
    new.manager_id := null;
  end if;
  if new.manager_id is not null and not exists (
    select 1 from public.profiles m
    where m.id = new.manager_id and m.deactivated_at is null and private.rank(m.role) > private.rank(new.role)
  ) then
    raise exception using errcode = '23514', message = 'Choose a manager who ranks above this person.';
  end if;
  if tg_op = 'UPDATE' and exists (
    select 1 from public.profiles r
    where r.manager_id = new.id and r.deactivated_at is null and private.rank(r.role) >= private.rank(new.role)
  ) then
    raise exception using errcode = '23514', message = 'Move the people who report to this person first.';
  end if;
  return new;
end $$;
create trigger check_rank before insert or update of role, manager_id on public.profiles
  for each row execute function private.check_rank();

-- Only the creator edits a task. Assignees move the status, and their "done" goes to
-- the creator for review. (No signed-in user means the dashboard or a job: no limits.)
create function private.guard_task() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is not null and old.created_by <> (select auth.uid()) then
    if (new.title, new.description, new.priority, new.due_date)
       is distinct from (old.title, old.description, old.priority, old.due_date) then
      raise exception using errcode = '42501', message = 'Only the person who created this task can change it.';
    end if;
    if new.status = 'done' and old.status <> 'done' then
      new.status := 'in_review';
    end if;
  end if;
  new.updated_at := now();
  new.completed_at := case when new.status = 'done' then coalesce(old.completed_at, now()) end;
  return new;
end $$;
create trigger guard_task before update on public.tasks
  for each row execute function private.guard_task();

-- Status and due-date changes appear in the task's chat as activity lines.
create function private.task_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
begin
  if me is null then
    return null;
  end if;
  if new.status is distinct from old.status then
    insert into public.messages (task_id, sender_id, kind, body) values (new.id, me, 'activity', case
      when new.status = 'in_review' then 'sent this for review'
      when new.status = 'done' and old.status = 'in_review' then 'approved this task'
      when new.status = 'done' then 'marked this done'
      when old.status in ('in_review', 'done') then 'reopened this task'
      else 'changed the status to ' || case new.status when 'todo' then 'To do' else 'In progress' end
    end);
  end if;
  if new.due_date is distinct from old.due_date then
    insert into public.messages (task_id, sender_id, kind, body) values (new.id, me, 'activity', case
      when new.due_date is null then 'removed the due date'
      else 'changed the due date to ' || to_char(new.due_date, 'FMDD Mon')
    end);
  end if;
  return null;
end $$;
create trigger task_activity after update of status, due_date on public.tasks
  for each row execute function private.task_activity();

-- Nobody waits on themselves: a self-assignment starts acknowledged, others start pending.
create function private.new_assignee() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.acknowledged_at := case when new.user_id = (select auth.uid()) then now() end;
  return new;
end $$;
create trigger new_assignee before insert on public.task_assignees
  for each row execute function private.new_assignee();

-- Added, removed and "Got it" appear in the chat; new assignees get a notification.
-- A new task's first assignees get no "added" line: inside the creating transaction the
-- task's created_at equals now().
create function private.assignee_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  who text := (select full_name from public.profiles where id = coalesce(new.user_id, old.user_id));
begin
  if tg_op = 'INSERT' then
    if new.user_id is distinct from me then
      insert into public.notifications (user_id, task_id, kind, actor_id)
      values (new.user_id, new.task_id, 'assigned', me);
    end if;
    if me is not null and not exists (select 1 from public.tasks where id = new.task_id and created_at = now()) then
      insert into public.messages (task_id, sender_id, kind, body) values (new.task_id, me, 'activity', 'added ' || who);
    end if;
  elsif tg_op = 'DELETE' then
    -- Their notifications for the task go too, so chat previews don't outlive their access.
    delete from public.notifications where user_id = old.user_id and task_id = old.task_id;
    if me is not null and exists (select 1 from public.tasks where id = old.task_id) then
      insert into public.messages (task_id, sender_id, kind, body) values (old.task_id, me, 'activity', 'removed ' || who);
    end if;
  elsif old.acknowledged_at is null and new.acknowledged_at is not null then
    insert into public.messages (task_id, sender_id, kind, body) values (new.task_id, new.user_id, 'activity', 'tapped Got it');
  end if;
  return null;
end $$;
create trigger assignee_activity after insert or delete or update of acknowledged_at on public.task_assignees
  for each row execute function private.assignee_activity();

-- A new message (or activity line) bumps one collapsed unread row for every other member,
-- and mentioned members also get a "mention" row.
create function private.message_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  sender text := (select split_part(full_name, ' ', 1) from public.profiles where id = new.sender_id);
  preview text := left(case
    when new.kind = 'activity' then sender || ' ' || new.body
    when new.body = '' then sender || ' sent a file'
    else sender || ': ' || new.body
  end, 140);
begin
  insert into public.notifications as n (user_id, task_id, kind, actor_id, preview)
  select m, new.task_id, 'message', new.sender_id, preview
  from private.task_members(new.task_id) m
  where m <> new.sender_id
  on conflict (user_id, task_id) where kind = 'message' and read_at is null
  do update set count = n.count + 1, actor_id = excluded.actor_id, preview = excluded.preview, created_at = now();

  insert into public.notifications (user_id, task_id, kind, actor_id, preview)
  select m, new.task_id, 'mention', new.sender_id, left(new.body, 140)
  from private.task_members(new.task_id) m
  where m = any (new.mentions) and m <> new.sender_id;
  return null;
end $$;
create trigger message_notify after insert on public.messages
  for each row execute function private.message_notify();

-- Functions the app calls ----------------------------------------------------------
-- They run as the caller, so the policies below still apply, except deactivate_user.

-- The task and its people in one transaction. The browser picks the id, so a retried
-- submit can't create a second task.
create function public.create_task(p_id uuid, p_title text, p_description text, p_priority text,
  p_due_date date, p_assignees uuid[])
returns void language plpgsql set search_path = '' as $$
begin
  if coalesce(cardinality(p_assignees), 0) = 0 then
    raise exception using errcode = '22023', message = 'Assign the task to at least one person.';
  end if;
  if exists (select 1 from unnest(p_assignees) a where not private.can_assign(a)) then
    raise exception using errcode = '42501', message = 'You can assign yourself and people on your team.';
  end if;
  -- Not "on conflict": that also applies the read rule to the new row, and a task isn't
  -- visible to its creator until it exists.
  begin
    insert into public.tasks (id, title, description, priority, due_date, created_by)
    values (p_id, trim(p_title), coalesce(p_description, ''), coalesce(p_priority, 'medium'), p_due_date, (select auth.uid()));
  exception when unique_violation then
    return; -- a retried submit: the first one created it
  end;
  insert into public.task_assignees (task_id, user_id) select distinct p_id, a from unnest(p_assignees) a;
end $$;

-- The creator's edit: fields and assignee changes in one transaction. People already on
-- the task may stay even if they have since moved teams.
create function public.update_task(p_id uuid, p_title text, p_description text, p_priority text,
  p_due_date date, p_assignees uuid[])
returns void language plpgsql set search_path = '' as $$
begin
  if coalesce(cardinality(p_assignees), 0) = 0 then
    raise exception using errcode = '22023', message = 'Assign the task to at least one person.';
  end if;
  update public.tasks
  set title = trim(p_title), description = coalesce(p_description, ''), priority = coalesce(p_priority, 'medium'),
    due_date = p_due_date
  where id = p_id and created_by = (select auth.uid());
  if not found then
    raise exception using errcode = '42501', message = 'Only the person who created this task can change it.';
  end if;
  if exists (
    select 1 from unnest(p_assignees) a
    where not private.can_assign(a)
      and not exists (select 1 from public.task_assignees where task_id = p_id and user_id = a)
  ) then
    raise exception using errcode = '42501', message = 'You can assign yourself and people on your team.';
  end if;
  delete from public.task_assignees where task_id = p_id and user_id <> all (p_assignees);
  insert into public.task_assignees (task_id, user_id)
  select distinct p_id, a from unnest(p_assignees) a
  where not exists (select 1 from public.task_assignees where task_id = p_id and user_id = a);
end $$;

-- A chat message and its files in one transaction. The browser picks the id, so a retry
-- is harmless. p_files: [{file_name, file_path, mime_type, size}], already uploaded.
create function public.send_message(p_id uuid, p_task uuid, p_body text, p_reply_to uuid default null,
  p_mentions uuid[] default '{}', p_files jsonb default '[]')
returns void language plpgsql set search_path = '' as $$
begin
  if trim(coalesce(p_body, '')) = '' and jsonb_array_length(coalesce(p_files, '[]')) = 0 then
    raise exception using errcode = '22023', message = 'Write a message or attach a file.';
  end if;
  insert into public.messages (id, task_id, sender_id, body, reply_to_id, mentions)
  values (p_id, p_task, (select auth.uid()), coalesce(p_body, ''), p_reply_to, coalesce(p_mentions, '{}'))
  on conflict (id) do nothing;
  if found then
    insert into public.attachments (task_id, message_id, uploaded_by, file_name, file_path, mime_type, size)
    select p_task, p_id, (select auth.uid()), f.file_name, f.file_path, f.mime_type, f.size
    from jsonb_to_recordset(coalesce(p_files, '[]')) as f (file_name text, file_path text, mime_type text, size bigint);
  end if;
end $$;

-- Opening a task: records the read (for "Seen") and clears its notifications.
create function public.mark_task_read(p_task uuid)
returns void language plpgsql set search_path = '' as $$
begin
  if private.is_task_member(p_task) then
    insert into public.task_reads (task_id, user_id) values (p_task, (select auth.uid()))
    on conflict (task_id, user_id) do update set last_read_at = now();
  end if;
  update public.notifications set read_at = now()
  where user_id = (select auth.uid()) and task_id = p_task and read_at is null;
end $$;

-- People the caller may assign, for the New Task picker.
create function public.assignable_users() returns setof public.profiles
language sql stable set search_path = '' as $$
  select * from public.profiles where private.can_assign(id) order by full_name
$$;

-- Top Management only. Moves the person's open assignments, the open tasks they created
-- and their reports to someone else, then deactivates them. Their history stays.
-- Runs as definer because it changes other people's rows; the app also blocks the login.
create function public.deactivate_user(p_user uuid, p_to uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if (select private.my_role()) is distinct from 'top_management' then
    raise exception using errcode = '42501', message = 'Only Top Management can deactivate people.';
  end if;
  if p_user = (select auth.uid()) then
    raise exception using errcode = '22023', message = 'You can''t deactivate yourself.';
  end if;
  if not exists (select 1 from public.profiles where id = p_user and deactivated_at is null) then
    raise exception using errcode = '22023', message = 'This person is already deactivated.';
  end if;
  if p_to = p_user or not exists (select 1 from public.profiles where id = p_to and deactivated_at is null) then
    raise exception using errcode = '22023', message = 'Choose an active person to take over.';
  end if;

  insert into public.task_assignees (task_id, user_id)
  select a.task_id, p_to from public.task_assignees a join public.tasks t on t.id = a.task_id
  where a.user_id = p_user and t.status <> 'done'
  on conflict do nothing;
  delete from public.task_assignees a using public.tasks t
  where t.id = a.task_id and a.user_id = p_user and t.status <> 'done';
  update public.tasks set created_by = p_to where created_by = p_user and status <> 'done';
  update public.profiles set manager_id = p_to where manager_id = p_user and deactivated_at is null;
  update public.profiles set deactivated_at = now() where id = p_user;
end $$;

-- Daily job: a reminder for each assignee of an open task due tomorrow (company time,
-- as TIMEZONE in lib/config.ts). Safe to re-run: at most one per person and task a day.
create function private.send_due_reminders() returns void
language sql security definer set search_path = '' as $$
  insert into public.notifications (user_id, task_id, kind)
  select a.user_id, t.id, 'due_soon'
  from public.tasks t
  join public.task_assignees a on a.task_id = t.id
  join public.profiles p on p.id = a.user_id and p.deactivated_at is null
  where t.status in ('todo', 'in_progress')
    and t.due_date = (now() at time zone 'Asia/Kolkata')::date + 1
    and not exists (
      select 1 from public.notifications n
      where n.user_id = a.user_id and n.task_id = t.id and n.kind = 'due_soon'
        and n.created_at > now() - interval '20 hours')
$$;

-- Row level security ---------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.tasks enable row level security;
alter table public.task_assignees enable row level security;
alter table public.messages enable row level security;
alter table public.attachments enable row level security;
alter table public.task_reads enable row level security;
alter table public.notifications enable row level security;

create policy "Active people see everyone" on public.profiles
  for select to authenticated using ((select private.my_role()) is not null);
create policy "Top Management edits people" on public.profiles
  for update to authenticated
  using ((select private.my_role()) = 'top_management')
  with check ((select private.my_role()) = 'top_management');

create policy "See the tasks your role allows" on public.tasks
  for select to authenticated using (private.can_see_task(id));
create policy "Create tasks as yourself" on public.tasks
  for insert to authenticated
  with check (created_by = (select auth.uid()) and (select private.my_role()) is not null);
create policy "Creator and assignees update" on public.tasks
  for update to authenticated using (private.is_task_member(id)) with check (private.is_task_member(id));
create policy "Creator deletes" on public.tasks
  for delete to authenticated using (private.is_task_creator(id));

create policy "See who is on visible tasks" on public.task_assignees
  for select to authenticated using (private.can_see_task(task_id));
create policy "Creator assigns people they may assign" on public.task_assignees
  for insert to authenticated with check (private.is_task_creator(task_id) and private.can_assign(user_id));
create policy "Assignees tap Got it on their own row" on public.task_assignees
  for update to authenticated
  using (user_id = (select auth.uid()) and (select private.my_role()) is not null)
  with check (user_id = (select auth.uid()));
create policy "Creator removes assignees" on public.task_assignees
  for delete to authenticated using (private.is_task_creator(task_id));

create policy "Members read the chat" on public.messages
  for select to authenticated using (private.is_task_member(task_id));
create policy "Members post as themselves" on public.messages
  for insert to authenticated with check (sender_id = (select auth.uid()) and private.is_task_member(task_id));

create policy "Members see the files" on public.attachments
  for select to authenticated using (private.is_task_member(task_id));
create policy "Members add files from their task's folder" on public.attachments
  for insert to authenticated
  with check (
    uploaded_by = (select auth.uid()) and private.is_task_member(task_id)
    and private.task_of(file_path) = task_id
    and (message_id is null or exists (
      select 1 from public.messages m
      where m.id = message_id and m.task_id = attachments.task_id and m.sender_id = (select auth.uid()))));

create policy "Members see who has read" on public.task_reads
  for select to authenticated using (private.is_task_member(task_id));
create policy "Record your own reads" on public.task_reads
  for insert to authenticated with check (user_id = (select auth.uid()) and private.is_task_member(task_id));
create policy "Update your own reads" on public.task_reads
  for update to authenticated
  using (user_id = (select auth.uid()) and private.is_task_member(task_id))
  with check (user_id = (select auth.uid()));

create policy "See your own notifications" on public.notifications
  for select to authenticated using (user_id = (select auth.uid()) and (select private.my_role()) is not null);
create policy "Mark your own notifications read" on public.notifications
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Access ---------------------------------------------------------------------------
-- Signed-in people reach the tables through the Data API and the policies pick the rows.
-- Visitors (anon) get nothing. Columns not listed are set by defaults and triggers.

revoke all on public.profiles, public.tasks, public.task_assignees, public.messages, public.attachments,
  public.task_reads, public.notifications from anon, authenticated;

grant select on public.profiles to authenticated;
grant update (full_name, role, manager_id) on public.profiles to authenticated;
grant select, delete on public.tasks to authenticated;
grant insert (id, title, description, priority, due_date, created_by) on public.tasks to authenticated;
grant update (title, description, priority, due_date, status) on public.tasks to authenticated;
grant select, delete on public.task_assignees to authenticated;
grant insert (task_id, user_id) on public.task_assignees to authenticated;
grant update (acknowledged_at) on public.task_assignees to authenticated;
grant select on public.messages to authenticated;
grant insert (id, task_id, sender_id, body, reply_to_id, mentions) on public.messages to authenticated;
grant select on public.attachments to authenticated;
grant insert (id, task_id, message_id, uploaded_by, file_name, file_path, mime_type, size)
  on public.attachments to authenticated;
grant select on public.task_reads to authenticated;
grant insert (task_id, user_id) on public.task_reads to authenticated;
grant update (last_read_at) on public.task_reads to authenticated;
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;

-- Postgres lets everyone execute new functions. Policies need the rule helpers; the app
-- needs the public functions; nobody else gets anything.
revoke all on all functions in schema private from public, anon, authenticated;
grant usage on schema private to authenticated;
grant execute on function private.my_role(), private.is_task_creator(uuid), private.is_task_member(uuid),
  private.can_see_task(uuid), private.can_assign(uuid), private.task_of(text) to authenticated;

revoke all on function public.create_task(uuid, text, text, text, date, uuid[]),
  public.update_task(uuid, text, text, text, date, uuid[]),
  public.send_message(uuid, uuid, text, uuid, uuid[], jsonb), public.mark_task_read(uuid),
  public.assignable_users(), public.deactivate_user(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.create_task(uuid, text, text, text, date, uuid[]),
  public.update_task(uuid, text, text, text, date, uuid[]),
  public.send_message(uuid, uuid, text, uuid, uuid[], jsonb), public.mark_task_read(uuid),
  public.assignable_users(), public.deactivate_user(uuid, uuid)
  to authenticated;

-- Files (Supabase Storage) ---------------------------------------------------------
-- A private bucket. Paths start with the task id, so the task's members decide access.
-- Uploads use signed upload URLs, downloads use signed URLs; both pass these policies.

insert into storage.buckets (id, name, public, file_size_limit)
values ('attachments', 'attachments', false, 26214400)
on conflict (id) do nothing;

create policy "Inloop: task members read files" on storage.objects
  for select to authenticated
  using (bucket_id = 'attachments' and private.is_task_member(private.task_of(name)));
create policy "Inloop: task members upload files" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'attachments' and private.is_task_member(private.task_of(name)));
create policy "Inloop: task creators delete files" on storage.objects
  for delete to authenticated
  using (bucket_id = 'attachments' and private.is_task_creator(private.task_of(name)));

-- Live updates (Supabase Realtime) -------------------------------------------------
-- Chat, "Seen" and the bell. Each event is checked against the subscriber's select policy.

alter publication supabase_realtime add table public.messages, public.task_reads, public.notifications;

-- Daily jobs (pg_cron, times in UTC) -----------------------------------------------
-- 03:30 UTC is 09:00 in Asia/Kolkata. Skipped with a warning where pg_cron isn't installed.

do $$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    raise warning 'pg_cron is not available: due-tomorrow reminders and notification cleanup are not scheduled.';
    return;
  end if;
  create extension if not exists pg_cron with schema pg_catalog;
  perform cron.schedule('inloop-due-reminders', '30 3 * * *', 'select private.send_due_reminders()');
  perform cron.schedule('inloop-tidy-notifications', '0 4 * * 0',
    $job$delete from public.notifications where read_at < now() - interval '90 days'$job$);
end $$;
