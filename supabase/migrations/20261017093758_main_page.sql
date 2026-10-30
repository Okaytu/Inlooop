-- Main page and task panel for real: the bin, stars, editing every field, asking for an
-- update, reopening with a reason, and one query each for the task list and a task's chat.

alter table public.tasks
  add column deleted_at timestamptz,      -- in the bin since; removed for good after 30 days
  add column update_asked_at timestamptz; -- the last "ask for an update", shown as "Asked 2 days ago"
create index tasks_in_bin on public.tasks (deleted_at) where deleted_at is not null;

-- Messages written in one transaction (a reopen and its reason, a status change and its
-- activity line) keep the order they were written in, instead of sharing one timestamp.
alter table public.messages alter column created_at set default clock_timestamp();

-- Tags are tidied the same way everywhere: trimmed, blanks and repeats (any case) dropped,
-- order kept, with errors written for people.
create function private.checked_tags(p_tags text[]) returns text[]
language plpgsql immutable set search_path = '' as $$
declare
  v_tags text[];
begin
  select coalesce(array_agg(t order by i), '{}') into v_tags
  from (
    select distinct on (lower(btrim(t))) btrim(t) as t, i
    from unnest(coalesce(p_tags, '{}')) with ordinality as u (t, i)
    where btrim(coalesce(t, '')) <> ''
    order by lower(btrim(t)), i
  ) kept;
  if cardinality(v_tags) > 10 then
    raise exception using errcode = '22023', message = 'Use up to 10 tags.';
  end if;
  if exists (select 1 from unnest(v_tags) t where char_length(t) > 24) then
    raise exception using errcode = '22023', message = 'Keep each tag to 24 characters.';
  end if;
  return v_tags;
end $$;

-- The bin ---------------------------------------------------------------------------
-- A binned task disappears for everyone except its creator and Top Management (who can
-- restore it). Its assignees lose the chat and files with it.

create or replace function private.is_task_member(p_task uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select (select private.my_role()) is not null and (
    exists (select 1 from public.tasks where id = p_task and created_by = (select auth.uid()))
    or exists (
      select 1 from public.task_assignees a join public.tasks t on t.id = a.task_id
      where a.task_id = p_task and a.user_id = (select auth.uid()) and t.deleted_at is null))
$$;

create or replace function private.can_see_task(p_task uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.tasks where id = p_task and deleted_at is not null)
      then (select private.my_role()) = 'top_management' or private.is_task_creator(p_task)
    else case (select private.my_role())
      when 'top_management' then true
      when 'manager' then private.is_task_member(p_task) or (
        exists (select 1 from public.tasks t where t.id = p_task and not t.private)
        and exists (
          select 1 from public.task_assignees a join public.profiles p on p.id = a.user_id
          where a.task_id = p_task and p.manager_id = (select auth.uid())))
      when 'employee' then private.is_task_member(p_task)
      else false
    end
  end
$$;

-- Deleting goes through the bin; only the daily clean-up removes tasks for good.
drop policy "Creator deletes" on public.tasks;
revoke delete on public.tasks from authenticated;

create function public.bin_task(p_task uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.tasks set deleted_at = now()
  where id = p_task and created_by = (select auth.uid()) and deleted_at is null
    and (select private.my_role()) is not null;
  if not found then
    raise exception using errcode = '42501', message = 'Only the person who created this task can delete it.';
  end if;
end $$;

create function public.restore_task(p_task uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.tasks set deleted_at = null
  where id = p_task and deleted_at > now() - interval '30 days'
    and (select private.my_role()) is not null
    and (created_by = (select auth.uid()) or (select private.my_role()) = 'top_management');
  if not found then
    raise exception using errcode = '42501', message = 'Only the person who created this task or Top Management can restore it.';
  end if;
end $$;

-- Editing every field ---------------------------------------------------------------

grant update (start_date, tags, private) on public.tasks to authenticated;

-- Only the creator edits a task; assignees move the status, and their "done" goes to the
-- creator for review. Only Top Management makes a task private. (No signed-in user means
-- the dashboard or a job: no limits.)
create or replace function private.guard_task() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is not null then
    if old.created_by <> (select auth.uid()) then
      if (new.title, new.description, new.priority, new.start_date, new.due_date, new.tags, new.private)
         is distinct from (old.title, old.description, old.priority, old.start_date, old.due_date, old.tags, old.private) then
        raise exception using errcode = '42501', message = 'Only the person who created this task can change it.';
      end if;
      if new.status = 'done' and old.status <> 'done' then
        new.status := 'in_review';
      end if;
    end if;
    if new.private and not old.private and coalesce((select private.my_role()), '') <> 'top_management' then
      raise exception using errcode = '42501', message = 'Only Top Management can make a task private.';
    end if;
  end if;
  new.updated_at := now();
  new.completed_at := case when new.status = 'done' then coalesce(old.completed_at, now()) end;
  return new;
end $$;

-- The creator's edit: every field and the assignee changes in one transaction. People
-- already on the task may stay even if they have since moved teams.
drop function public.update_task(uuid, text, text, text, date, uuid[]);
create function public.update_task(p_id uuid, p_title text, p_description text, p_priority text,
  p_start_date date, p_due_date date, p_tags text[], p_private boolean, p_assignees uuid[])
returns void language plpgsql set search_path = '' as $$
declare
  v_tags text[] := private.checked_tags(p_tags);
begin
  if trim(coalesce(p_title, '')) = '' then
    raise exception using errcode = '22023', message = 'Give the task a title.';
  end if;
  if coalesce(cardinality(p_assignees), 0) = 0 then
    raise exception using errcode = '22023', message = 'Assign the task to at least one person.';
  end if;
  if p_start_date > p_due_date then
    raise exception using errcode = '22023', message = 'The start date is after the due date.';
  end if;
  update public.tasks
  set title = trim(p_title), description = coalesce(p_description, ''), priority = coalesce(p_priority, 'medium'),
    start_date = p_start_date, due_date = p_due_date, tags = v_tags, private = coalesce(p_private, false)
  where id = p_id and created_by = (select auth.uid()) and deleted_at is null;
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

-- create_task, unchanged except that it shares the tag tidying.
create or replace function public.create_task(p_id uuid, p_title text, p_description text, p_priority text,
  p_due_date date, p_assignees uuid[], p_start_date date default null, p_tags text[] default '{}',
  p_private boolean default false)
returns void language plpgsql set search_path = '' as $$
declare
  v_tags text[];
begin
  if coalesce(cardinality(p_assignees), 0) = 0 then
    raise exception using errcode = '22023', message = 'Assign the task to at least one person.';
  end if;
  if exists (select 1 from unnest(p_assignees) a where not private.can_assign(a)) then
    raise exception using errcode = '42501', message = 'You can assign yourself and people on your team.';
  end if;
  if coalesce(p_private, false) and coalesce((select private.my_role()), '') <> 'top_management' then
    raise exception using errcode = '42501', message = 'Only Top Management can make a task private.';
  end if;
  if p_start_date > p_due_date then
    raise exception using errcode = '22023', message = 'The start date is after the due date.';
  end if;
  v_tags := private.checked_tags(p_tags);
  -- Not "on conflict": that also applies the read rule to the new row, and a task isn't
  -- visible to its creator until it exists.
  begin
    insert into public.tasks (id, title, description, priority, start_date, due_date, tags, private, created_by)
    values (p_id, trim(p_title), coalesce(p_description, ''), coalesce(p_priority, 'medium'), p_start_date, p_due_date,
      v_tags, coalesce(p_private, false), (select auth.uid()));
  exception when unique_violation then
    if exists (
      select 1 from public.tasks
      where id = p_id and created_by = (select auth.uid())
        and (title, description, priority, start_date, due_date, tags, private) is not distinct from
          (trim(p_title), coalesce(p_description, ''), coalesce(p_priority, 'medium'), p_start_date, p_due_date, v_tags,
           coalesce(p_private, false))
    ) and (select array_agg(user_id order by user_id) from public.task_assignees where task_id = p_id)
      is not distinct from (select array_agg(distinct a order by a) from unnest(p_assignees) a) then
      return; -- the same save again: the first one created it
    end if;
    raise exception using errcode = '22023', message = 'This task was already saved, without your latest changes.';
  end;
  insert into public.task_assignees (task_id, user_id) select distinct p_id, a from unnest(p_assignees) a;
end $$;

-- Ask for an update ---------------------------------------------------------------------
-- Whoever gave the work or oversees it (the creator, Top Management, an assignee's manager)
-- can nudge the people doing it, at most once an hour. It shows in the task's chat.
create function public.ask_for_update(p_task uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.can_see_task(p_task)
     or exists (select 1 from public.task_assignees where task_id = p_task and user_id = (select auth.uid())) then
    raise exception using errcode = '42501',
      message = 'Only the person who gave this task, a manager of the people on it or Top Management can ask for an update.';
  end if;
  if not exists (select 1 from public.tasks where id = p_task and status <> 'done' and deleted_at is null) then
    raise exception using errcode = '22023', message = 'This task is already done.';
  end if;
  if exists (select 1 from public.tasks where id = p_task and update_asked_at > now() - interval '1 hour') then
    raise exception using errcode = '22023', message = 'Someone asked for an update less than an hour ago.';
  end if;
  update public.tasks set update_asked_at = now() where id = p_task;
  insert into public.messages (task_id, sender_id, kind, body) values (p_task, (select auth.uid()), 'activity', 'asked for an update');
end $$;

-- Reopen asks why: the creator reopens with what needs fixing, posted in the chat.
create function public.reopen_task(p_task uuid, p_reason text) returns void
language plpgsql set search_path = '' as $$
begin
  if trim(coalesce(p_reason, '')) = '' then
    raise exception using errcode = '22023', message = 'Say what needs fixing.';
  end if;
  update public.tasks set status = 'in_progress'
  where id = p_task and created_by = (select auth.uid()) and status in ('in_review', 'done') and deleted_at is null;
  if not found then
    raise exception using errcode = '42501', message = 'Only the person who created this task can reopen it.';
  end if;
  insert into public.messages (task_id, sender_id, body) values (p_task, (select auth.uid()), left(trim(p_reason), 4000));
end $$;

-- Stars: each person's own, on tasks they can see -----------------------------------------

create table public.task_stars (
  user_id uuid not null references public.profiles (id) on delete cascade,
  task_id uuid not null references public.tasks (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, task_id)
);
create index on public.task_stars (task_id);
alter table public.task_stars enable row level security;
create policy "See your own stars" on public.task_stars
  for select to authenticated using (user_id = (select auth.uid()));
create policy "Star tasks you can see" on public.task_stars
  for insert to authenticated with check (user_id = (select auth.uid()) and private.can_see_task(task_id));
create policy "Remove your own stars" on public.task_stars
  for delete to authenticated using (user_id = (select auth.uid()));
revoke all on public.task_stars from anon, authenticated;
grant select, insert (user_id, task_id), delete on public.task_stars to authenticated;

-- Reads ---------------------------------------------------------------------------------

-- The task list in one round trip: every task you can see (or your bin), with its people,
-- your star, your unread chat count and the latest message (members only, by the usual
-- rules). Runs as the caller.
create function public.task_list(p_bin boolean default false)
returns table (
  id uuid, title text, description text, priority text, status text, start_date date, due_date date,
  tags text[], private boolean, created_at timestamptz, completed_at timestamptz, deleted_at timestamptz,
  update_asked_at timestamptz, created_by jsonb, assignees jsonb, starred boolean, unread int, latest jsonb
)
language sql stable set search_path = '' as $$
  select t.id, t.title, t.description, t.priority, t.status, t.start_date, t.due_date, t.tags, t.private,
    t.created_at, t.completed_at, t.deleted_at, t.update_asked_at,
    (select jsonb_build_object('id', p.id, 'full_name', p.full_name, 'avatar_path', p.avatar_path)
     from public.profiles p where p.id = t.created_by),
    coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'full_name', p.full_name, 'avatar_path', p.avatar_path,
        'acknowledged_at', a.acknowledged_at) order by a.created_at)
      from public.task_assignees a join public.profiles p on p.id = a.user_id
      where a.task_id = t.id), '[]'),
    exists (select 1 from public.task_stars s where s.task_id = t.id and s.user_id = (select auth.uid())),
    coalesce((
      select sum(n.count)::int from public.notifications n
      where n.task_id = t.id and n.user_id = (select auth.uid()) and n.kind = 'message' and n.read_at is null), 0),
    (select jsonb_build_object('sender', split_part(p.full_name, ' ', 1), 'body', left(m.body, 140), 'at', m.created_at)
     from public.messages m join public.profiles p on p.id = m.sender_id
     where m.task_id = t.id and m.kind = 'text'
     order by m.created_at desc limit 1)
  from public.tasks t
  where (t.deleted_at is not null) = coalesce(p_bin, false)
  order by t.created_at desc
  limit 500 -- ponytail: no paging yet; add it when a person can see more than 500 tasks
$$;

-- A task's chat and files: messages with their reply quote and files, the task's files,
-- and when everyone else on the task last read it (for "Seen"). Members only, by the
-- usual rules; others get an empty thread.
create function public.task_thread(p_task uuid) returns jsonb
language sql stable set search_path = '' as $$
  with others as (
    select m from private.task_members(p_task) m where m <> (select auth.uid())
  ), files as (
    select f.id, f.message_id, f.created_at, jsonb_build_object('id', f.id, 'file_name', f.file_name, 'mime_type', f.mime_type,
      'size', f.size, 'file_path', f.file_path, 'created_at', f.created_at,
      'uploaded_by', jsonb_build_object('id', u.id, 'full_name', u.full_name, 'avatar_path', u.avatar_path)) as file
    from public.attachments f join public.profiles u on u.id = f.uploaded_by
    where f.task_id = p_task
  )
  select jsonb_build_object(
    'messages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id, 'kind', m.kind, 'body', m.body, 'created_at', m.created_at,
        'sender', jsonb_build_object('id', s.id, 'full_name', s.full_name, 'avatar_path', s.avatar_path),
        'reply_to', case when r.id is not null
          then jsonb_build_object('sender_name', split_part(rs.full_name, ' ', 1), 'body', left(r.body, 200)) end,
        'attachments', coalesce((select jsonb_agg(f.file order by f.created_at) from files f where f.message_id = m.id), '[]')
      ) order by m.created_at)
      from public.messages m
      join public.profiles s on s.id = m.sender_id
      left join public.messages r on r.id = m.reply_to_id
      left join public.profiles rs on rs.id = r.sender_id
      where m.task_id = p_task), '[]'),
    'attachments', coalesce((select jsonb_agg(f.file order by f.created_at) from files f), '[]'),
    'others_read_at', (
      select case when count(r.user_id) = (select count(*) from others) then min(r.last_read_at) end
      from public.task_reads r where r.task_id = p_task and r.user_id in (select m from others))
  )
$$;

-- Workload counts and reminders skip binned tasks.
create or replace function public.people()
returns table (
  id uuid, full_name text, email text, role text, manager_id uuid, avatar_path text, away_until date,
  joined_at timestamptz, deactivated_at timestamptz, open_assigned int, open_created int, late int
)
language sql stable set search_path = '' as $$
  select p.id, p.full_name, p.email, p.role, p.manager_id, p.avatar_path, p.away_until, p.joined_at, p.deactivated_at,
    (select count(*)::int from public.task_assignees a join public.tasks t on t.id = a.task_id
      where a.user_id = p.id and t.status <> 'done' and t.deleted_at is null),
    (select count(*)::int from public.tasks t where t.created_by = p.id and t.status <> 'done' and t.deleted_at is null),
    (select count(*)::int from public.task_assignees a join public.tasks t on t.id = a.task_id
      where a.user_id = p.id and t.status <> 'done' and t.deleted_at is null
        and t.due_date < (now() at time zone 'Asia/Kolkata')::date)
  from public.profiles p
  order by p.full_name
$$;

create or replace function private.send_due_reminders() returns void
language sql security definer set search_path = '' as $$
  insert into public.notifications (user_id, task_id, kind)
  select a.user_id, t.id, 'due_soon'
  from public.tasks t
  join public.task_assignees a on a.task_id = t.id
  join public.profiles p on p.id = a.user_id and p.deactivated_at is null
  where t.status in ('todo', 'in_progress') and t.deleted_at is null
    and t.due_date = (now() at time zone 'Asia/Kolkata')::date + 1
    and not exists (
      select 1 from public.notifications n
      where n.user_id = a.user_id and n.task_id = t.id and n.kind = 'due_soon'
        and n.created_at > now() - interval '20 hours')
$$;

revoke all on function private.checked_tags(text[]),
  public.bin_task(uuid), public.restore_task(uuid),
  public.update_task(uuid, text, text, text, date, date, text[], boolean, uuid[]),
  public.ask_for_update(uuid), public.reopen_task(uuid, text), public.task_list(boolean), public.task_thread(uuid)
  from public, anon, authenticated;
grant execute on function private.checked_tags(text[]),
  public.bin_task(uuid), public.restore_task(uuid),
  public.update_task(uuid, text, text, text, date, date, text[], boolean, uuid[]),
  public.ask_for_update(uuid), public.reopen_task(uuid, text), public.task_list(boolean), public.task_thread(uuid)
  to authenticated;
-- task_thread reads the people on the task through private.task_members.
grant execute on function private.task_members(uuid) to authenticated;
