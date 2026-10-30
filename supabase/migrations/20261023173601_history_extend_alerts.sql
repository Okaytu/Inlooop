-- Task history, Extend, deadline alerts and integrity fixes (Phase 1 of the plan of 23 Oct 2026).
--
--   task_events      every change of status, every change of due date and every ask for an update,
--                    with who made it (null: nobody signed in, as for a job or a script) and when.
--                    Private: only definer functions read it. A send-back or a reopen (reopen_task) and
--                    a later due date (extend_due_date) keep their reason, the chat message saying why.
--   Extend           extend_due_date: the person who gave a task moves its due date later and says why,
--                    in the task's chat, and its assignees hear it in the bell. Any other way, a later
--                    date is refused (D1); a first date, an earlier one or none work as before.
--   Reopen (B-03)    the creator sends work back or reopens it only through reopen_task, which asks why.
--   Got it (B-02)    stamped once, with the server's time: it can't be back-dated or cleared.
--   The bin (B-01)   a binned task is again seen only by its creator and Top Management, also when it
--                    was given to someone below a manager.
--   Deadline alerts  three more kinds of bell row: due_in_2_days, overdue and extended.
--
-- Rebuilt from their latest versions (a later change to any of them must be carried over here):
--   private.guard_task                   20261017104924_main_page_review_fixes.sql:5-28
--   public.reopen_task                   20261018071511_bell.sql:91-116
--   private.new_assignee and its trigger 20261016180729_init.sql:277-284
--   private.can_see_task                 20261018142833_team_below.sql:31-43, with the bin branch of
--                                        20261017093758_main_page.sql:51-53
--   private.send_due_reminders           20261017093758_main_page.sql:347-360 (its pg_cron job,
--                                        20261016180729_init.sql:629, still runs it at 09:00 IST)
--   notifications_kind_check             20261018122733_timebudget.sql:26-28
--   public.edit_message                  20261017143451_live_chat.sql:60-89
--   public.delete_message                20261017171739_checklists_and_time.sql:413-438

-- History ------------------------------------------------------------------------------------------

create table private.task_events (
  id bigint generated always as identity primary key,
  task_id uuid not null references public.tasks (id) on delete cascade,
  kind text not null check (kind in ('started', 'to_do', 'submitted', 'taken_back', 'returned', 'approved', 'closed',
    'reopened', 'due', 'update_asked')),
  actor_id uuid references public.profiles (id) on delete set null,  -- null: nobody signed in (a job, a script)
  old_due date, new_due date,                                        -- 'due' only
  reason_id uuid references public.messages (id) on delete set null, -- why: returned and reopened, and a later 'due'
  created_at timestamptz not null default clock_timestamp()
);
create index on private.task_events (task_id, created_at);
alter table private.task_events enable row level security; -- no policies: definer functions only

-- After each change of status, due date or ask for an update, by anyone (a person, the dashboard, a
-- job). Chat lines and bell rows still need someone signed in, as before. Taking back a task you sent
-- for review is taken_back; its creator sending it back is returned. An ask counts only when it is
-- newer than the last one, so moving it back in time (a restamp) writes nothing.
create function private.task_history() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
begin
  if new.status is distinct from old.status then
    insert into private.task_events (task_id, kind, actor_id) values (new.id, case
      when new.status = 'in_review' then 'submitted'
      when new.status = 'done' and old.status = 'in_review' then 'approved'
      when new.status = 'done' then 'closed'
      when old.status = 'in_review' and me <> new.created_by then 'taken_back'
      when old.status = 'in_review' then 'returned'
      when old.status = 'done' then 'reopened'
      when new.status = 'in_progress' then 'started'
      else 'to_do'
    end, me);
  end if;
  if new.due_date is distinct from old.due_date then
    insert into private.task_events (task_id, kind, actor_id, old_due, new_due)
    values (new.id, 'due', me, old.due_date, new.due_date);
  end if;
  if new.update_asked_at > coalesce(old.update_asked_at, '-infinity') then
    insert into private.task_events (task_id, kind, actor_id) values (new.id, 'update_asked', me);
  end if;
  return null;
end $$;
create trigger task_history after update of status, due_date, update_asked_at on public.tasks
  for each row execute function private.task_history();
create index on private.task_events (reason_id) where reason_id is not null;

-- The due date a task had just before it was last removed (null: it never had one, or it has one now
-- and that is what counts). Moving "later" is measured against it, so a removal can't reset the clock.
create function private.removed_due(p_task uuid) returns date
language sql stable security definer set search_path = '' as $$
  select e.old_due from private.task_events e
  where e.task_id = p_task and e.kind = 'due' and e.new_due is null
  order by e.id desc limit 1
$$;

-- Changing a task ------------------------------------------------------------------------------------

-- Only the creator edits a task; assignees move the status, and their "done" goes to the creator for
-- review. An approved task stays approved for them. Only Top Management makes a task private. The
-- creator sends work back or reopens it (in review or done to anything but done) only through
-- reopen_task, and moves the due date later only through extend_due_date: both ask why, and set a flag
-- for this one change. (No signed-in user means the dashboard or a job: no limits.)
create or replace function private.guard_task() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is not null then
    if old.created_by <> (select auth.uid()) then
      if (new.title, new.description, new.priority, new.start_date, new.due_date, new.tags, new.private)
         is distinct from (old.title, old.description, old.priority, old.start_date, old.due_date, old.tags, old.private) then
        raise exception using errcode = '42501', message = 'Only the person who created this task can change it.';
      end if;
      if old.status = 'done' and new.status <> 'done' then
        raise exception using errcode = '42501', message = 'Only the person who created this task can reopen it.';
      end if;
      if new.status = 'done' and old.status <> 'done' then
        new.status := 'in_review';
      end if;
    else
      if old.status in ('in_review', 'done') and new.status not in ('done', old.status)
         and current_setting('inloop.reopening', true) is distinct from 'on' then
        raise exception using errcode = '42501', message = 'To reopen this task, use Reopen and say what needs fixing.';
      end if;
      -- Later than the date it has, or, with none now, than the one it had before that was removed:
      -- otherwise removing the date and setting a later one would skip Extend.
      if new.due_date > coalesce(old.due_date, private.removed_due(new.id))
         and current_setting('inloop.extending', true) is distinct from 'on' then
        raise exception using errcode = '42501', message = 'To move the due date later, use Extend and say why.';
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

-- Reopening, as before (20261018071511_bell.sql): the creator says what needs fixing, it goes into the
-- chat, and the assignees hear why in the bell. It is now the one way the creator sends work back or
-- reopens it, and the history keeps the reason. The task is locked first, as in extend_due_date: if
-- the assignee takes it back at the same moment, this finds it already open, rather than posting a
-- reason for a reopen that didn't happen and pinning it on an older send-back.
create or replace function public.reopen_task(p_task uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_status text;
  v_creator uuid;
  v_reason uuid;
begin
  if trim(coalesce(p_reason, '')) = '' then
    raise exception using errcode = '22023', message = 'Say what needs fixing.';
  end if;
  select status, created_by into v_status, v_creator from public.tasks where id = p_task and deleted_at is null
  for update;
  if not found or v_creator <> (select auth.uid()) or (select private.my_role()) is null then
    raise exception using errcode = '42501', message = 'Only the person who created this task can reopen it.';
  end if;
  if v_status not in ('in_review', 'done') then
    raise exception using errcode = '22023', message = 'This task is already open.';
  end if;
  perform set_config('inloop.reopening', 'on', true);
  update public.tasks set status = 'in_progress' where id = p_task;
  perform set_config('inloop.reopening', '', true);
  insert into public.messages (task_id, sender_id, body) values (p_task, (select auth.uid()), left(trim(p_reason), 4000))
  returning id into v_reason;
  update private.task_events set reason_id = v_reason
  where id = (select max(id) from private.task_events where task_id = p_task and kind in ('returned', 'reopened'));
  insert into public.notifications (user_id, task_id, kind, actor_id, message_id)
  select m, p_task, 'reopened', (select auth.uid()), v_reason
  from private.task_members(p_task) m
  where m <> (select auth.uid())
    and exists (select 1 from public.task_assignees a where a.task_id = p_task and a.user_id = m);
end $$;

-- Moving the due date later: only the person who gave the task, while it isn't done or in the bin and
-- has a due date (or had one, before it was removed), saying why. The change writes its chat line and
-- history as any due-date change does; the reason follows in the chat, the history keeps it, and each
-- assignee but the creator gets an extended row in the bell. The same date again changes nothing (a
-- retry). Any day after the current one is taken, past ones too (the seed replays old extensions); the
-- app keeps to today or later.
create function public.extend_due_date(p_task uuid, p_due date, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_task public.tasks;
  v_from date; -- the date it moves on from: its due date, or the one removed last
  v_reason uuid;
begin
  if trim(coalesce(p_reason, '')) = '' then
    raise exception using errcode = '22023', message = 'Say why it needs more time.';
  end if;
  select * into v_task from public.tasks where id = p_task for update;
  v_from := coalesce(v_task.due_date, private.removed_due(p_task));
  if not found or v_task.created_by <> (select auth.uid()) or (select private.my_role()) is null then
    raise exception using errcode = '42501', message = 'Only the person who gave this task can move its due date.';
  elsif v_task.deleted_at is not null or v_task.status = 'done' then
    raise exception using errcode = '22023', message = 'This task is done or in the bin, so its due date can’t move later.';
  elsif v_from is null then
    raise exception using errcode = '22023', message = 'This task has no due date to extend.';
  elsif p_due = v_task.due_date then
    return; -- already moved there (a retry)
  elsif p_due is null or p_due <= v_from then
    raise exception using errcode = '22023', message = 'Choose a date after the current due date.';
  end if;
  perform set_config('inloop.extending', 'on', true);
  update public.tasks set due_date = p_due where id = p_task;
  perform set_config('inloop.extending', '', true);
  insert into public.messages (task_id, sender_id, body) values (p_task, (select auth.uid()), left(trim(p_reason), 4000))
  returning id into v_reason;
  update private.task_events set reason_id = v_reason
  where id = (select max(id) from private.task_events where task_id = p_task and kind = 'due');
  insert into public.notifications (user_id, task_id, kind, actor_id, preview)
  select m, p_task, 'extended', (select auth.uid()), 'Now due ' || to_char(p_due, 'Dy FMDD Mon')
  from private.task_members(p_task) m
  where m <> (select auth.uid())
    and exists (select 1 from public.task_assignees a where a.task_id = p_task and a.user_id = m);
end $$;

-- Reasons stay as written ----------------------------------------------------------------------------

-- Editing or deleting your own message, as before (20261017143451_live_chat.sql and
-- 20261017171739_checklists_and_time.sql), but not the reason given for sending work back, reopening
-- it or moving its due date: the history and the KPI pages show it, so it can't be softened or wiped
-- afterwards.
create or replace function public.edit_message(p_id uuid, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_msg public.messages;
  v_body text := trim(coalesce(p_body, ''));
  v_name text;
begin
  select * into v_msg from public.messages
  where id = p_id and sender_id = (select auth.uid()) and kind = 'text' and private.is_task_member(task_id)
  for update;
  if not found then
    raise exception using errcode = '42501', message = 'You can only edit your own messages.';
  elsif v_msg.deleted_at is not null then
    raise exception using errcode = '22023', message = 'This message was deleted.';
  elsif exists (select 1 from private.task_events where reason_id = p_id) then
    raise exception using errcode = '22023', message = 'This is the reason for sending work back or moving its due date, so it stays as written.';
  elsif v_msg.created_at < now() - interval '15 minutes' then
    raise exception using errcode = '22023', message = 'You can edit a message for 15 minutes after sending it.';
  elsif v_body = '' and not exists (select 1 from public.attachments where message_id = p_id) then
    raise exception using errcode = '22023', message = 'Write something, or delete the message.';
  elsif v_body = v_msg.body then
    return; -- nothing changed (or a retry)
  end if;
  update public.messages set body = v_body, edited_at = now(), updated_at = now() where id = p_id;
  v_name := (select split_part(full_name, ' ', 1) from public.profiles where id = v_msg.sender_id);
  update public.notifications set preview = left(case
      when kind = 'mention' then v_body
      when v_body = '' then v_name || ' sent a file'
      else v_name || ': ' || v_body
    end, 140)
  where message_id = p_id and user_id in (select private.task_members(v_msg.task_id));
end $$;

create or replace function public.delete_message(p_id uuid) returns text[]
language plpgsql security definer set search_path = '' as $$
declare
  v_msg public.messages;
  v_paths text[];
begin
  select * into v_msg from public.messages
  where id = p_id and sender_id = (select auth.uid()) and kind = 'text' and private.is_task_member(task_id)
  for update;
  if not found then
    raise exception using errcode = '42501', message = 'You can only delete your own messages.';
  elsif v_msg.deleted_at is not null then
    return '{}'; -- already deleted (a retry)
  elsif exists (select 1 from private.task_events where reason_id = p_id) then
    raise exception using errcode = '22023', message = 'This is the reason for sending work back or moving its due date, so it stays as written.';
  elsif v_msg.created_at < now() - interval '15 minutes' then
    raise exception using errcode = '22023', message = 'You can delete a message for 15 minutes after sending it.';
  end if;
  v_paths := array(select file_path from public.attachments where message_id = p_id order by created_at);
  update public.messages set body = '', mentions = '{}', reply_to_id = null, deleted_at = now(), updated_at = now()
  where id = p_id;
  delete from public.attachments where message_id = p_id;
  delete from public.notifications where message_id = p_id and kind = 'mention';
  update public.notifications
  set preview = (select split_part(full_name, ' ', 1) from public.profiles where id = v_msg.sender_id) || ' deleted a message'
  where message_id = p_id;
  return v_paths;
end $$;

-- Got it ------------------------------------------------------------------------------------------

-- Nobody waits on themselves: a self-assignment starts acknowledged, others start pending. "Got it" is
-- the server's time, once: a time sent with it is ignored, and it can't be cleared or tapped again.
-- With nobody signed in (the seed, scripts) any value is kept.
create or replace function private.new_assignee() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null then
    return new;
  end if;
  new.acknowledged_at := case
    when tg_op = 'UPDATE' then coalesce(old.acknowledged_at, case when new.acknowledged_at is not null then now() end)
    when new.user_id = (select auth.uid()) then now()
  end;
  return new;
end $$;
drop trigger new_assignee on public.task_assignees;
create trigger new_assignee before insert or update of acknowledged_at on public.task_assignees
  for each row execute function private.new_assignee();

-- Who sees a task -----------------------------------------------------------------------------------

-- As before (20261018142833_team_below.sql), and a binned task again only its creator and Top
-- Management (who can restore it), as in 20261017093758_main_page.sql: not the managers above the
-- people on it.
create or replace function private.can_see_task(p_task uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.tasks where id = p_task and deleted_at is not null)
      then (select private.my_role()) = 'top_management' or private.is_task_creator(p_task)
    else case (select private.my_role())
      when 'top_management' then true
      when 'manager' then private.is_task_member(p_task) or (
        exists (select 1 from public.tasks where id = p_task and not private)
        and exists (
          select 1 from public.task_assignees a
          where a.task_id = p_task and a.user_id = any (private.below((select auth.uid())))))
      when 'employee' then private.is_task_member(p_task)
      else false
    end
  end
$$;

-- Deadline alerts ---------------------------------------------------------------------------------

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in
  ('assigned', 'message', 'mention', 'due_soon', 'update_asked', 'reopened', 'review', 'approved', 'over_time',
   'due_in_2_days', 'overdue', 'extended'));

-- Daily job (09:00 company time, as TIMEZONE in lib/config.ts), for open tasks (to do or in progress,
-- not in the bin) by their due date:
--   in 2 days  due_in_2_days to the people on it and the person who gave it (once, if both)
--   tomorrow   due_soon to the people on it, as before
--   yesterday  overdue to the person who gave it, saying where it stands and who has it
-- Deactivated people get nothing. Safe to re-run: at most one of each per person and task in 20 hours.
create or replace function private.send_due_reminders() returns void
language sql security definer set search_path = '' as $$
  with due as (
    select t.id, t.created_by, t.status, t.due_date - (now() at time zone 'Asia/Kolkata')::date as days
    from public.tasks t
    where t.status in ('todo', 'in_progress') and t.deleted_at is null
      and t.due_date - (now() at time zone 'Asia/Kolkata')::date in (2, 1, -1)
  ), reminders as (
    select m as user_id, d.id as task_id, 'due_in_2_days' as kind, null::text as preview
    from due d cross join lateral private.task_members(d.id) m
    where d.days = 2
    union all
    select a.user_id, d.id, 'due_soon', null
    from due d join public.task_assignees a on a.task_id = d.id
    where d.days = 1
    union all
    select d.created_by, d.id, 'overdue', left(concat_ws(' · ', case d.status when 'todo' then 'To do' else 'In progress' end, (
        select string_agg(split_part(p.full_name, ' ', 1), ', ' order by a.created_at, p.full_name)
        from public.task_assignees a join public.profiles p on p.id = a.user_id
        where a.task_id = d.id)), 140)
    from due d
    where d.days = -1
  )
  insert into public.notifications (user_id, task_id, kind, preview)
  select r.user_id, r.task_id, r.kind, r.preview
  from reminders r join public.profiles p on p.id = r.user_id and p.deactivated_at is null
  where not exists (
    select 1 from public.notifications n
    where n.user_id = r.user_id and n.task_id = r.task_id and n.kind = r.kind
      and n.created_at > now() - interval '20 hours')
$$;

-- Access ------------------------------------------------------------------------------------------
-- The history: nobody through the API. Replaced functions keep their grants. The trigger and the job
-- run only inside the database (revoked again here, to be sure); the app calls extend_due_date.

revoke all on private.task_events from public, anon, authenticated;
revoke all on function private.task_history(), private.removed_due(uuid), private.send_due_reminders(),
  public.extend_due_date(uuid, date, text) from public, anon, authenticated;
grant execute on function public.extend_due_date(uuid, date, text) to authenticated;
