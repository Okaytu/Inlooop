-- Two changes to due dates (the owner, 27 Oct 2026).
--
--   Sending back late work with a new date. Sending work back or reopening it can give a new due date
--        in the same go: reopen_task takes p_due, and a date later than the one it has moves it there
--        as extend_due_date does (the history keeps an Extend, the reason is the send-back's, and the
--        assignees get the extended bell row). Without p_due (the app before this change), as before.
--   Undo after dragging a deadline earlier. The calendar's toast puts back the date it had:
--        undo_due_change, for the person who gave the task, within 30 seconds of their own latest
--        due-date change, and only one that moved it earlier, back to the date it moved from. It needs
--        no Extend (guard_task lets it through) and Activity says "put the due date back to …".
--
-- Copied from their newest versions (a later change to any must be carried over here):
--   private.guard_task     20261024082022_qa_fixes_1.sql
--   public.reopen_task     20261024082022_qa_fixes_1.sql (dropped and made again, with p_due)
--   private.task_activity  20261027100000_qa_fixes_3.sql

-- Only the creator edits a task; assignees move the status, and their "done" goes to the creator for
-- review. An approved task stays approved for them. Only Top Management makes a task private. The
-- creator sends work back or reopens it (in review or done to anything but done) only through
-- reopen_task, moves the due date later only through extend_due_date or reopen_task (both ask why) or
-- undo_due_change (an earlier move just made, put back), each setting a flag for this one change, and
-- never puts it in review: that is the assignees' hand-in. (No signed-in user means the dashboard or a
-- job: no limits.)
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
         and current_setting('inloop.extending', true) is distinct from 'on'
         and current_setting('inloop.undoing', true) is distinct from 'on' then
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

-- Reopening, as before: the creator says what needs fixing, it goes into the chat, and the assignees
-- hear why in the bell; the history keeps the reason. The task is locked first, so a take-back at the
-- same moment finds it already open. p_due: a new due date as well, later than the one it has (or the
-- one removed last), set as extend_due_date sets it, with the same reason; null: the date stays.
drop function public.reopen_task(uuid, text);
create function public.reopen_task(p_task uuid, p_reason text, p_due date default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_text text := private.trim_blank(p_reason);
  v_status text;
  v_creator uuid;
  v_from date; -- the date it moves on from: its due date, or the one removed last
  v_reason uuid;
begin
  if v_text = '' then
    raise exception using errcode = '22023', message = 'Say what needs fixing.';
  end if;
  select status, created_by, coalesce(due_date, private.removed_due(p_task)) into v_status, v_creator, v_from
  from public.tasks where id = p_task and deleted_at is null
  for update;
  if not found or v_creator <> (select auth.uid()) or (select private.my_role()) is null then
    raise exception using errcode = '42501', message = 'Only the person who created this task can reopen it.';
  end if;
  if v_status not in ('in_review', 'done') then
    raise exception using errcode = '22023', message = 'This task is already open.';
  elsif p_due is not null and v_from is null then
    raise exception using errcode = '22023', message = 'This task has no due date to extend.';
  elsif p_due <= v_from then
    raise exception using errcode = '22023', message = 'Choose a date after the current due date.';
  end if;
  -- The date first, so "sent this back" or "reopened this task" stays next to the reason in the chat
  -- (lib/export.ts reads them as a pair).
  if p_due is not null then
    perform set_config('inloop.extending', 'on', true);
    update public.tasks set due_date = p_due where id = p_task;
    perform set_config('inloop.extending', '', true);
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
  if p_due is not null then
    update private.task_events set reason_id = v_reason
    where id = (select max(id) from private.task_events where task_id = p_task and kind = 'due');
    insert into public.notifications (user_id, task_id, kind, actor_id, preview)
    select m, p_task, 'extended', (select auth.uid()), 'Now due ' || to_char(p_due, 'Dy FMDD Mon')
    from private.task_members(p_task) m
    where m <> (select auth.uid())
      and exists (select 1 from public.task_assignees a where a.task_id = p_task and a.user_id = m);
  end if;
end $$;
revoke all on function public.reopen_task(uuid, text, date) from public, anon, authenticated;
grant execute on function public.reopen_task(uuid, text, date) to authenticated;

-- Undo, from the toast after the person who gave a task dragged its deadline earlier: the date it had
-- comes back without Extend, since it never really moved. Only their own latest due-date change on the
-- task, made in the last 30 seconds, that moved it earlier, and only back to the date it moved from,
-- while the task is open and out of the bin. p_start: the start date it had, when the drag moved that
-- too (the calendar keeps a task's length); null leaves it.
create function public.undo_due_change(p_task uuid, p_due date, p_start date default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_task public.tasks;
  v_last private.task_events;
begin
  select * into v_task from public.tasks where id = p_task for update;
  if not found or v_task.created_by <> (select auth.uid()) or (select private.my_role()) is null then
    raise exception using errcode = '42501', message = 'Only the person who gave this task can move its due date.';
  end if;
  select * into v_last from private.task_events where task_id = p_task and kind = 'due' order by id desc limit 1;
  if (v_task.deleted_at is null and v_task.status <> 'done'
      and v_last.actor_id = (select auth.uid()) and v_last.created_at >= now() - interval '30 seconds'
      and v_last.new_due < v_last.old_due and p_due = v_last.old_due and v_task.due_date = v_last.new_due) is not true then
    raise exception using errcode = '22023', message = 'That change can’t be undone any more.';
  end if;
  perform set_config('inloop.undoing', 'on', true);
  update public.tasks set due_date = p_due, start_date = coalesce(p_start, start_date) where id = p_task;
  perform set_config('inloop.undoing', '', true);
end $$;
revoke all on function public.undo_due_change(uuid, date, date) from public, anon, authenticated;
grant execute on function public.undo_due_change(uuid, date, date) to authenticated;

-- As before, and an undone move says so.
create or replace function private.task_activity() returns trigger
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
      when old.status = 'in_review' and me <> new.created_by then 'took this back from review'
      when old.status = 'in_review' then 'sent this back'
      when old.status = 'done' then 'reopened this task'
      else 'changed the status to ' || case new.status when 'todo' then 'To do' else 'In progress' end
    end);
  end if;
  if new.due_date is distinct from old.due_date then
    insert into public.messages (task_id, sender_id, kind, body) values (new.id, me, 'activity', case
      when new.due_date is null then 'removed the due date'
      -- Extend (extend_due_date): from its due date, or the one removed last, as extend_due_date measures it.
      when current_setting('inloop.extending', true) = 'on' then 'extended the due date '
        || coalesce('from ' || to_char(coalesce(old.due_date, private.removed_due(new.id)), 'FMDD Mon') || ' ', '')
        || 'to ' || to_char(new.due_date, 'FMDD Mon')
      when current_setting('inloop.undoing', true) = 'on' then 'put the due date back to ' || to_char(new.due_date, 'FMDD Mon')
      else 'changed the due date to ' || to_char(new.due_date, 'FMDD Mon')
    end);
  end if;
  return null;
end $$;
