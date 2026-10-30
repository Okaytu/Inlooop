-- The security review of 20261030110000_owner_bins.sql: a 'binned' bell row showed the task's current title
-- whatever happened to the task later. It now shows only while the task is still the reader's own.
-- my_notifications is copied from 20261030110000_owner_bins.sql.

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
        -- binned is about a task in the bin, which seen leaves out: shown while the task is still yours
        -- (bin_task sends it to the creator only), so it never names a task you can't see.
        or (n.kind = 'binned' and (select private.my_role()) is not null and exists (
          select 1 from public.tasks bt where bt.id = n.task_id and bt.created_by = (select auth.uid()))))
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
