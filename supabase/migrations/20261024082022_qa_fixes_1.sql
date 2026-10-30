-- Fixes from the security review of 24 Oct 2026 (before the KPI page and the team dashboard go live).
--
--   1. Dates stay between the years 1900 and 9999. 'infinity', BC and year-0268 dates were taken: the
--      9 AM reminders subtract dates, so one such task stopped the reminders for everyone, and the
--      app can't show them.
--   2. The person who gave a task doesn't send it for review: they mark it done. Before, they could put
--      it in review themselves, which writes a hand-in the assignee never made into the history the
--      KPI page reads.
--   3. A reason made of spaces, line breaks or invisible characters counts as no reason.
--
-- guard_task, reopen_task and extend_due_date are copied from 20261023173601_history_extend_alerts.sql.

-- 1. Dates -----------------------------------------------------------------------------------------
-- Not valid: checked on every row added or changed from now on, without a scan of the rows already
-- there (none are expected outside the range; a bad one has to be fixed before its row can change).

alter table public.tasks add constraint tasks_dates_sane check (
  due_date between date '1900-01-01' and date '9999-12-31'
  and start_date between date '1900-01-01' and date '9999-12-31') not valid;
alter table public.checklist_items add constraint checklist_items_due_sane check (
  due_date between date '1900-01-01' and date '9999-12-31') not valid;
alter table public.profiles add constraint profiles_away_sane check (
  away_until between date '1900-01-01' and date '9999-12-31') not valid;

-- 2. Changing a task ---------------------------------------------------------------------------------

-- Only the creator edits a task; assignees move the status, and their "done" goes to the creator for
-- review. An approved task stays approved for them. Only Top Management makes a task private. The
-- creator sends work back or reopens it (in review or done to anything but done) only through
-- reopen_task, moves the due date later only through extend_due_date (both ask why, and set a flag
-- for this one change), and never puts it in review: that is the assignees' hand-in. (No signed-in
-- user means the dashboard or a job: no limits.)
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
      if new.status = 'in_review' and old.status <> 'in_review' then
        raise exception using errcode = '42501', message = 'You gave this task, so mark it Done when it''s finished.';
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

-- 3. Reasons -----------------------------------------------------------------------------------------

-- The text without the spaces, line breaks and invisible characters (zero-width spaces, the byte order
-- mark) around it: what is left is the reason, and nothing left means none was given.
create function private.trim_blank(p_text text) returns text
language sql immutable set search_path = '' as $$
  select btrim(coalesce(p_text, ''), U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\180E\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\200B\200C\200D\2028\2029\202F\205F\2060\3000\FEFF')
$$;
revoke all on function private.trim_blank(text) from public, anon, authenticated;

-- Reopening, as before: the creator says what needs fixing, it goes into the chat, and the assignees
-- hear why in the bell; the history keeps the reason. The task is locked first, so a take-back at the
-- same moment finds it already open.
create or replace function public.reopen_task(p_task uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_text text := private.trim_blank(p_reason);
  v_status text;
  v_creator uuid;
  v_reason uuid;
begin
  if v_text = '' then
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
  insert into public.messages (task_id, sender_id, body) values (p_task, (select auth.uid()), left(v_text, 4000))
  returning id into v_reason;
  update private.task_events set reason_id = v_reason
  where id = (select max(id) from private.task_events where task_id = p_task and kind in ('returned', 'reopened'));
  insert into public.notifications (user_id, task_id, kind, actor_id, message_id)
  select m, p_task, 'reopened', (select auth.uid()), v_reason
  from private.task_members(p_task) m
  where m <> (select auth.uid())
    and exists (select 1 from public.task_assignees a where a.task_id = p_task and a.user_id = m);
end $$;

-- Moving the due date later, as before: only the person who gave the task, while it isn't done or in
-- the bin and has a due date (or had one, before it was removed), saying why. The same date again
-- changes nothing (a retry).
create or replace function public.extend_due_date(p_task uuid, p_due date, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_text text := private.trim_blank(p_reason);
  v_task public.tasks;
  v_from date; -- the date it moves on from: its due date, or the one removed last
  v_reason uuid;
begin
  if v_text = '' then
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
  insert into public.messages (task_id, sender_id, body) values (p_task, (select auth.uid()), left(v_text, 4000))
  returning id into v_reason;
  update private.task_events set reason_id = v_reason
  where id = (select max(id) from private.task_events where task_id = p_task and kind = 'due');
  insert into public.notifications (user_id, task_id, kind, actor_id, preview)
  select m, p_task, 'extended', (select auth.uid()), 'Now due ' || to_char(p_due, 'Dy FMDD Mon')
  from private.task_members(p_task) m
  where m <> (select auth.uid())
    and exists (select 1 from public.task_assignees a where a.task_id = p_task and a.user_id = m);
end $$;
