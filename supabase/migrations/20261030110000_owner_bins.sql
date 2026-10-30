-- The owner deletes anyone's task (the owner, 30 Oct 2026): it goes to the bin as anyone's own does,
-- restorable for 30 days (restore_task already lets Top Management bring any task back), and its creator
-- gets a bell notice, "Nit moved Q2 close to the bin". Other Top Management still delete only their own.
--   notifications_kind_check   + 'binned'                       (20261029110000_peer_tasks.sql)
--   bin_task                   the creator, or the owner        (20261027090000_done_work_counts.sql)
--   my_notifications           keeps the creator's 'binned' row although the task is in the bin
--                                                               (20261027100000_qa_fixes_3.sql)
-- No pop-up for it: push_target leaves binned tasks out, so the bell is where it shows.

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in
  ('assigned', 'message', 'mention', 'due_soon', 'update_asked', 'reopened', 'review', 'approved', 'over_time',
   'due_in_2_days', 'overdue', 'extended', 'handed_over', 'timer_capped', 'finished', 'team_task', 'binned'));

create or replace function public.bin_task(p_task uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_creator uuid;
begin
  update public.tasks set deleted_at = now()
  where id = p_task and deleted_at is null and (select private.my_role()) is not null
    and (created_by = (select auth.uid()) or (select private.is_owner()))
  returning created_by into v_creator;
  if found then
    -- The task's history says who put it in the bin and when (the owner, 27 Oct: a log on each person's KPI page).
    insert into private.task_events (task_id, kind, actor_id) values (p_task, 'binned', (select auth.uid()));
    -- Someone else's task, binned by the owner: its creator hears of it, unless they have left.
    if v_creator is distinct from (select auth.uid())
       and exists (select 1 from public.profiles where id = v_creator and deactivated_at is null) then
      insert into public.notifications (user_id, task_id, kind, actor_id) values (v_creator, p_task, 'binned', (select auth.uid()));
    end if;
    return;
  end if;
  if exists (select 1 from public.tasks where id = p_task and deleted_at is not null
      and (created_by = (select auth.uid()) or (select private.is_owner()))) then
    raise exception using errcode = '22023', message = 'This task is already in the bin.';
  end if;
  raise exception using errcode = '42501', message = 'Only the person who created this task, or the owner, can delete it.';
end $$;

create or replace function public.my_notifications() returns jsonb
language sql stable security definer set search_path = '' as $$
  with seen as materialized (
    -- The tasks you can see that aren't in the bin, with whether you are in each one's chat.
    select v.id, v.member from private.visible_tasks() v
    join public.tasks t on t.id = v.id and t.deleted_at is null
  ), shown as materialized (
    select n.* from public.notifications n
    where n.user_id = (select auth.uid())
      and (n.task_id in (select s.id from seen s)
        -- handed_over is about a task you can no longer see, so seen can't carry it; signed in and
        -- active is the whole rule, as private.visible_tasks applies it to every other kind.
        or (n.kind = 'handed_over' and (select private.my_role()) is not null)
        -- binned is about a task in the bin, which seen leaves out; only its creator gets one (bin_task).
        or (n.kind = 'binned' and (select private.my_role()) is not null))
      and not (n.kind = 'message' and exists (
        select 1 from public.notifications s
        where s.user_id = n.user_id and s.task_id = n.task_id and s.kind <> 'message' and s.created_at = n.created_at))
  ), listed as (
    -- Every unread row (up to 100), so each one the badge counts is in the list, and the newest 30 besides.
    -- Rows of one moment (the 9 AM reminders) in a fixed order, so which of them make the cut stays put.
    (select id from shown where read_at is null order by created_at desc, kind, id limit 100)
    union
    (select id from shown order by created_at desc, kind, id limit 30)
  )
  select jsonb_build_object(
    'unread', (select count(*) from shown where read_at is null),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', n.id, 'kind', n.kind, 'count', n.count, 'read_at', n.read_at, 'created_at', n.created_at,
        -- A handover quotes the title it was written with, never the task's current one (see above).
        'task', jsonb_build_object('id', n.task_id, 'title', case when n.kind = 'handed_over' then n.preview else t.title end),
        'actor', case when p.id is not null
          then jsonb_build_object('id', p.id, 'full_name', p.full_name, 'avatar_path', p.avatar_path) end,
        'preview', case when n.kind = 'reopened'
          then (select left(m.body, 140) from public.messages m
            where m.id = n.message_id and m.deleted_at is null and (s.member or (select private.is_owner())))
          when n.kind = 'handed_over' then null -- its preview column holds the title, not a message
          else n.preview end,
        'activity', exists (select 1 from public.messages m
          where m.id = n.message_id and m.kind = 'activity' and (s.member or (select private.is_owner()))),
        -- A reopen that sent work back from review, not one after approval: its reason is a send-back's.
        'back', n.kind = 'reopened' and exists (select 1 from private.task_events e
          where e.reason_id = n.message_id and e.kind = 'returned')
      ) order by n.created_at desc, n.kind, n.id)
      from (select * from shown where id in (select id from listed)) n
      join public.tasks t on t.id = n.task_id
      left join seen s on s.id = n.task_id
      left join public.profiles p on p.id = n.actor_id), '[]'))
$$;
