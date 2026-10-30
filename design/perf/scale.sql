-- More of the test company, for timing the reads at scale (throwaway harness database only):
-- perf.scale(n, mode) adds n - 1 copies of every test-company task (id 5eed…, the 3 real tasks are
-- left alone) with everything on it: assignees, chat, files, reads, bell rows, stars, checklist, time
-- and history, with new ids (a copy's ids keep the 5eed prefix, so cleanup.sql takes them too).
--   history  copy k is the same 13-week story k × 13 weeks earlier (weekdays kept): dates and times
--            move back together. What is still open in the story is finished in the copy, 1 to 10
--            days after the copy's "now" (approved or closed by its giver, timers stopped then), the
--            bin isn't copied (the daily job has emptied it), and read bell rows older than 90 days
--            are left out (the weekly tidy job). The company has used Inloop for n quarters: n x the
--            history, the same open work.
--   busy     copy k happens at the same moments (k microseconds later, so nothing ties), statuses,
--            dates and the bin as they are, its timers stopped now (one runs per person): n x the
--            work in the same quarter, open work included.
-- Rows are written with triggers and foreign-key checks off (session_replication_role), so nothing
-- fires twice; every reference inside a copy points into the same copy.
create schema if not exists perf;

create or replace function perf.cid(k int, id uuid) returns uuid
language sql immutable as $$ select overlay(md5(k || ':' || id) placing '5eed' from 1 for 4)::uuid $$;

-- 10 x the people: perf.people(n) adds n - 1 copies of the 47 test people below the directors (same
-- layers, teams and departments, "Neha Joshi 2", neha.joshi+2@…), each copy with its own copy of every
-- test-company task, as the busy copies are (same moments, statuses and dates). The 3 directors stay
-- the same 3 and give and review every copy's work, as they do the originals'. Timers keep running
-- (each copy is someone else).
create or replace function perf.people(p_times int) returns text
language plpgsql set search_path = '' as $$
begin
  perform set_config('session_replication_role', 'replica', true);
  create temp table src on commit drop as select * from public.tasks where id::text like '5eed%' and id::text not like '5eedc0de%';
  for k in 1 .. p_times - 1 loop
    create temp table pm on commit drop as
      select p.id as old, perf.cid(100 + k, p.id) as new from public.profiles p
      where p.email like '%@seed.inloop.test' and p.email not like '%+%' and p.role <> 'top_management';
    insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at)
    select pm.new, replace(u.email, '@', '+' || k || '@'), jsonb_build_object('full_name', p.full_name || ' ' || (k + 1)),
      u.email_confirmed_at, u.created_at
    from pm join auth.users u on u.id = pm.old join public.profiles p on p.id = pm.old;
    insert into public.profiles (id, full_name, email, role, manager_id, joined_at, deactivated_at, created_at, avatar_path,
      away_until, chat_theme, chat_bg, chat_bg_path, level_id, orbit_angle, is_owner)
    select pm.new, p.full_name || ' ' || (k + 1), replace(p.email, '@', '+' || k || '@'), p.role, coalesce(b.new, p.manager_id),
      p.joined_at, p.deactivated_at, p.created_at, p.avatar_path, p.away_until, p.chat_theme, p.chat_bg, p.chat_bg_path,
      p.level_id, null, false
    from pm join public.profiles p on p.id = pm.old left join pm b on b.old = p.manager_id;
    insert into public.department_members (department_id, user_id, is_lead)
    select d.department_id, pm.new, false from public.department_members d join pm on pm.old = d.user_id;

    insert into public.tasks (id, title, description, priority, status, due_date, created_by, created_at, updated_at,
      completed_at, deleted_at, update_asked_at, start_date, tags, private)
    select perf.cid(100 + k, t.id), t.title, t.description, t.priority, t.status, t.due_date, coalesce(c.new, t.created_by),
      t.created_at + k * interval '1 microsecond', t.updated_at, t.completed_at, t.deleted_at, t.update_asked_at,
      t.start_date, t.tags, t.private
    from src t left join pm c on c.old = t.created_by;
    insert into public.task_assignees (task_id, user_id, acknowledged_at, created_at, planned_min, over_notified_at)
    select perf.cid(100 + k, a.task_id), coalesce(u.new, a.user_id), a.acknowledged_at, a.created_at, a.planned_min, a.over_notified_at
    from public.task_assignees a join src t on t.id = a.task_id left join pm u on u.old = a.user_id;
    insert into public.messages (id, task_id, sender_id, kind, body, reply_to_id, mentions, created_at, edited_at, deleted_at, updated_at)
    select perf.cid(100 + k, m.id), perf.cid(100 + k, m.task_id), coalesce(u.new, m.sender_id), m.kind, m.body,
      case when m.reply_to_id is not null then perf.cid(100 + k, m.reply_to_id) end,
      array(select coalesce(x.new, y.v) from unnest(m.mentions) with ordinality y (v, i) left join pm x on x.old = y.v order by y.i),
      m.created_at + k * interval '1 microsecond', m.edited_at, m.deleted_at, m.updated_at
    from public.messages m join src t on t.id = m.task_id left join pm u on u.old = m.sender_id;
    insert into public.task_reads (task_id, user_id, last_read_at)
    select perf.cid(100 + k, r.task_id), coalesce(u.new, r.user_id), r.last_read_at
    from public.task_reads r join src t on t.id = r.task_id left join pm u on u.old = r.user_id;
    insert into public.notifications (id, user_id, task_id, kind, actor_id, preview, count, read_at, created_at, message_id)
    select perf.cid(100 + k, n.id), coalesce(u.new, n.user_id), perf.cid(100 + k, n.task_id), n.kind, coalesce(x.new, n.actor_id),
      n.preview, n.count, n.read_at, n.created_at + k * interval '1 microsecond',
      case when n.message_id is not null then perf.cid(100 + k, n.message_id) end
    from public.notifications n join src t on t.id = n.task_id left join pm u on u.old = n.user_id left join pm x on x.old = n.actor_id;
    insert into public.task_stars (user_id, task_id, created_at)
    select coalesce(u.new, s.user_id), perf.cid(100 + k, s.task_id), s.created_at
    from public.task_stars s join src t on t.id = s.task_id left join pm u on u.old = s.user_id;
    insert into public.checklist_items (id, task_id, title, note, assignee_id, due_date, done_at, created_at)
    select perf.cid(100 + k, c.id), perf.cid(100 + k, c.task_id), c.title, c.note, coalesce(u.new, c.assignee_id), c.due_date,
      c.done_at, c.created_at
    from public.checklist_items c join src t on t.id = c.task_id left join pm u on u.old = c.assignee_id;
    insert into public.time_entries (id, task_id, user_id, started_at, minutes, created_at)
    select perf.cid(100 + k, e.id), perf.cid(100 + k, e.task_id), coalesce(u.new, e.user_id), e.started_at,
      -- a director's running timer is theirs alone: their copies' ones stop now
      case when e.minutes is null and u.new is null
        then least(greatest(round(extract(epoch from now() - e.started_at) / 60), 1), 1440)::int else e.minutes end,
      e.created_at
    from public.time_entries e join src t on t.id = e.task_id left join pm u on u.old = e.user_id;
    insert into private.task_events (task_id, kind, actor_id, old_due, new_due, reason_id, created_at)
    select perf.cid(100 + k, e.task_id), e.kind, coalesce(u.new, e.actor_id), e.old_due, e.new_due,
      case when e.reason_id is not null then perf.cid(100 + k, e.reason_id) end, e.created_at
    from private.task_events e join src t on t.id = e.task_id left join pm u on u.old = e.actor_id
    order by e.id;
    drop table pm;
  end loop;
  return format('%s people, %s tasks, %s messages, %s bell rows, %s time entries, %s events',
    (select count(*) from public.profiles), (select count(*) from public.tasks), (select count(*) from public.messages),
    (select count(*) from public.notifications), (select count(*) from public.time_entries), (select count(*) from private.task_events));
end $$;

create or replace function perf.scale(p_times int, p_mode text default 'history') returns text
language plpgsql set search_path = '' as $$
declare
  hist boolean := p_mode = 'history';
  back interval;
  dd int;
begin
  if p_mode not in ('history', 'busy') or p_times < 2 then
    raise exception 'perf.scale(n >= 2, history | busy)';
  end if;
  perform set_config('session_replication_role', 'replica', true);
  create temp table src on commit drop as
    select * from public.tasks where id::text like '5eed%' and (not hist or deleted_at is null);
  for k in 1 .. p_times - 1 loop
    back := case when hist then make_interval(days => 91 * k) else make_interval(secs => -k / 1000000.0) end;
    dd := case when hist then 91 * k else 0 end;
    -- When an open task of the story is finished in a history copy.
    create temp table fin on commit drop as
      select t.id, now() - back + make_interval(hours => 24 + ((hashtext(t.id::text)::bigint % 216) + 216)::int % 216) as at, t.status
      from src t where hist and t.status <> 'done';

    insert into public.tasks (id, title, description, priority, status, due_date, created_by, created_at, updated_at,
      completed_at, deleted_at, update_asked_at, start_date, tags, private)
    select perf.cid(k, t.id), t.title, t.description, t.priority, case when f.id is not null then 'done' else t.status end,
      t.due_date - dd, t.created_by, t.created_at - back, coalesce(f.at, t.updated_at - back),
      coalesce(f.at, t.completed_at - back), t.deleted_at - back, t.update_asked_at - back, t.start_date - dd, t.tags, t.private
    from src t left join fin f on f.id = t.id;

    insert into public.task_assignees (task_id, user_id, acknowledged_at, created_at, planned_min, over_notified_at)
    select perf.cid(k, a.task_id), a.user_id, a.acknowledged_at - back, a.created_at - back, a.planned_min, a.over_notified_at - back
    from public.task_assignees a join src t on t.id = a.task_id;

    insert into public.messages (id, task_id, sender_id, kind, body, reply_to_id, mentions, created_at, edited_at, deleted_at, updated_at)
    select perf.cid(k, m.id), perf.cid(k, m.task_id), m.sender_id, m.kind, m.body,
      case when m.reply_to_id is not null then perf.cid(k, m.reply_to_id) end, m.mentions,
      m.created_at - back, m.edited_at - back, m.deleted_at - back, m.updated_at - back
    from public.messages m join src t on t.id = m.task_id;

    insert into public.attachments (id, task_id, message_id, uploaded_by, file_name, file_path, mime_type, size, created_at, duration_ms)
    select perf.cid(k, x.id), perf.cid(k, x.task_id), case when x.message_id is not null then perf.cid(k, x.message_id) end,
      x.uploaded_by, x.file_name, perf.cid(k, x.task_id) || substr(x.file_path, strpos(x.file_path, '/')), x.mime_type, x.size,
      x.created_at - back, x.duration_ms
    from public.attachments x join src t on t.id = x.task_id;

    insert into public.task_reads (task_id, user_id, last_read_at)
    select perf.cid(k, r.task_id), r.user_id, r.last_read_at - back from public.task_reads r join src t on t.id = r.task_id;

    insert into public.notifications (id, user_id, task_id, kind, actor_id, preview, count, read_at, created_at, message_id)
    select perf.cid(k, n.id), n.user_id, perf.cid(k, n.task_id), n.kind, n.actor_id, n.preview, n.count, n.read_at - back,
      n.created_at - back, case when n.message_id is not null then perf.cid(k, n.message_id) end
    from public.notifications n join src t on t.id = n.task_id
    where not (hist and coalesce(n.read_at - back < now() - interval '90 days', false));

    insert into public.task_stars (user_id, task_id, created_at)
    select s.user_id, perf.cid(k, s.task_id), s.created_at - back from public.task_stars s join src t on t.id = s.task_id;

    insert into public.checklist_items (id, task_id, title, note, assignee_id, due_date, done_at, created_at)
    select perf.cid(k, c.id), perf.cid(k, c.task_id), c.title, c.note, c.assignee_id, c.due_date - dd, c.done_at - back, c.created_at - back
    from public.checklist_items c join src t on t.id = c.task_id;

    insert into public.time_entries (id, task_id, user_id, started_at, minutes, created_at)
    select perf.cid(k, e.id), perf.cid(k, e.task_id), e.user_id, e.started_at - back,
      coalesce(e.minutes, least(greatest(round(extract(epoch from coalesce(f.at, now()) - (e.started_at - back)) / 60), 1), 1440)::int),
      e.created_at - back
    from public.time_entries e join src t on t.id = e.task_id left join fin f on f.id = t.id;

    insert into private.task_events (task_id, kind, actor_id, old_due, new_due, reason_id, created_at)
    select perf.cid(k, e.task_id), e.kind, e.actor_id, e.old_due - dd, e.new_due - dd,
      case when e.reason_id is not null then perf.cid(k, e.reason_id) end, e.created_at - back
    from private.task_events e join src t on t.id = e.task_id
    order by e.id;
    insert into private.task_events (task_id, kind, actor_id, created_at)
    select perf.cid(k, f.id), case when f.status = 'in_review' then 'approved' else 'closed' end, t.created_by, f.at
    from fin f join src t on t.id = f.id;
    drop table fin;
  end loop;
  return format('%s tasks, %s messages, %s bell rows, %s time entries, %s checklist items, %s events',
    (select count(*) from public.tasks), (select count(*) from public.messages), (select count(*) from public.notifications),
    (select count(*) from public.time_entries), (select count(*) from public.checklist_items),
    (select count(*) from private.task_events));
end $$;
