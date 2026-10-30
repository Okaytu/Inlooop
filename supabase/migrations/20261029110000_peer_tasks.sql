-- Who gives tasks to whom (the owner, 29 Oct 2026).
--
--   Anyone on your level or below. Top Management gives to Top, Middle and Lower management; Middle to
--        Middle and Lower, anyone in the company, not only their own people; Lower to Lower. Everyone
--        still gives to themselves, and the owner to anyone. (Before: Top to anyone but Top, Middle to
--        the people who report to them, Lower only to themselves.)
--   Same level, no review. When the person who gave the task is on the assignee's level, the
--        assignee's Done is final: no In review, and the giver hears "finished". Work given from a
--        level above still goes to the giver to approve, as before.
--   Given from outside the team. When someone outside the assignee's line (not above them, not
--        under their manager) gives them a task, their manager hears of it in the bell: "Kavita assigned
--        Neha …". Not for a private task, which their manager can't see.
--
-- Copied from their newest versions (a later change to any must be carried over here):
--   private.can_assign             20261024110016_owner_powers.sql
--   public.assignable_people       20261027140000_speed.sql
--   private.guard_task             20261027110000_sendback_date_undo.sql
--   notifications_kind_check       20261027100000_qa_fixes_3.sql
--   private.status_notify          20261018071511_bell.sql (and its trigger)
--   private.assignee_activity      20261027130000_ticks_got_it.sql
--   private.task_activity          20261027110000_sendback_date_undo.sql

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in
  ('assigned', 'message', 'mention', 'due_soon', 'update_asked', 'reopened', 'review', 'approved', 'over_time',
   'due_in_2_days', 'overdue', 'extended', 'handed_over', 'timer_capped', 'finished', 'team_task'));

-- Whether I may give this person a task: active, and myself, or on my level or below (the owner: anyone).
create or replace function private.can_assign(p_person uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
    where p.id = p_person and p.deactivated_at is null and (
      p.id = (select auth.uid())
      or (select private.is_owner())
      or private.rank(p.role) <= private.rank((select private.my_role()))))
$$;

-- The New task picker's people: as can_assign says, with each one's workload. (It runs as the caller,
-- who can't run private.rank: its order is written out.)
create or replace function public.assignable_people()
returns table (
  id uuid, full_name text, email text, role text, manager_id uuid, avatar_path text, away_until date,
  joined_at timestamptz, deactivated_at timestamptz, open_assigned int, open_created int, late int
)
language sql stable set search_path = '' as $$
  select p.* from public.people() p
  cross join (select (select auth.uid()) as me, (select private.my_role()) as r, (select private.is_owner()) as o) x
  where p.deactivated_at is null
    and (p.id = x.me or x.o
      or array_position(array['employee', 'manager', 'top_management'], p.role)
         <= array_position(array['employee', 'manager', 'top_management'], x.r))
  order by p.full_name
$$;

-- As before, and an assignee's Done is final when the person who gave the task is on their level.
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
      if new.status = 'done' and old.status <> 'done'
         and (select role from public.profiles where id = old.created_by) is distinct from (select private.my_role()) then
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

-- As before (sent for review: the giver hears; approved: the assignees do), and an assignee finishing
-- a task from their own level tells the giver.
create or replace function private.status_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  v_kind text := case when new.status = 'in_review' then 'review' when me = new.created_by then 'approved' else 'finished' end;
begin
  if me is null then
    return null;
  end if;
  insert into public.notifications (user_id, task_id, kind, actor_id)
  select m, new.id, v_kind, me
  from private.task_members(new.id) m
  where m <> me and case v_kind
    when 'approved' then old.status = 'in_review'
      and exists (select 1 from public.task_assignees a where a.task_id = new.id and a.user_id = m)
    else m = new.created_by
  end;
  return null;
end $$;
drop trigger status_notify on public.tasks;
create trigger status_notify after update of status on public.tasks
  for each row when ((new.status = 'in_review' and old.status <> 'in_review')
    or (new.status = 'done' and old.status <> 'done'))
  execute function private.status_notify();

-- As before, and a task given by someone outside the assignee's line tells their manager.
create or replace function private.assignee_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  who text := (select full_name from public.profiles where id = coalesce(new.user_id, old.user_id));
  v_handover boolean := current_setting('inloop.handover', true) = 'on';
begin
  if tg_op = 'INSERT' then
    if new.user_id is distinct from me then
      insert into public.notifications (user_id, task_id, kind, actor_id, email)
      values (new.user_id, new.task_id, 'assigned', me, coalesce(current_setting('inloop.email', true), '') = 'on');
    end if;
    -- The giver is outside their line (not above them, not under their manager): their manager hears
    -- who gave their person what (the name is kept in the row, as handed_over keeps the title).
    if me is not null and not v_handover and new.user_id <> me then
      insert into public.notifications (user_id, task_id, kind, actor_id, preview)
      select p.manager_id, new.task_id, 'team_task', me, p.full_name
      from public.profiles p
      join public.profiles boss on boss.id = p.manager_id and boss.deactivated_at is null
      where p.id = new.user_id and p.manager_id <> me
        and not (new.user_id = any (private.below(me)))
        and not (me = any (private.below(p.manager_id)))
        and not exists (select 1 from public.tasks where id = new.task_id and private);
    end if;
    if me is not null and not v_handover
       and not exists (select 1 from public.tasks where id = new.task_id and created_at = now()) then
      insert into public.messages (task_id, sender_id, kind, body) values (new.task_id, me, 'activity',
        case when new.user_id = me then 'joined this task' else 'added ' || who end);
    end if;
  elsif tg_op = 'DELETE' then
    -- Their notifications for the task go too, so chat previews don't outlive their access.
    delete from public.notifications where user_id = old.user_id and task_id = old.task_id;
    if me is not null and exists (select 1 from public.tasks where id = old.task_id) then
      if not v_handover then
        insert into public.messages (task_id, sender_id, kind, body) values (old.task_id, me, 'activity',
          case when old.user_id = me then 'left this task' else 'removed ' || who end);
      end if;
      -- Someone else took it off them: one row saying so, in place of everything just deleted.
      -- Leaving a task yourself needs no telling.
      -- The title is written into the row now, as a record of what happened: they knew it while they
      -- were on the task, and shouldn't keep learning what it is called afterwards (renamed, made
      -- private, binned).
      if old.user_id is distinct from me then
        insert into public.notifications (user_id, task_id, kind, actor_id, preview)
        values (old.user_id, old.task_id, 'handed_over', me, (select title from public.tasks where id = old.task_id));
      end if;
    end if;
  elsif old.acknowledged_at is null and new.acknowledged_at is not null then
    insert into public.messages (task_id, sender_id, kind, body) values (new.task_id, new.user_id, 'activity',
      case when current_setting('inloop.saw', true) = 'on' then 'saw this task' else 'tapped Got it' end);
  end if;
  return null;
end $$;

-- As before, and only the giver "approved" it: an assignee on their level finishing it from review
-- marked it done.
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
      when new.status = 'done' and old.status = 'in_review' and me = new.created_by then 'approved this task'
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
