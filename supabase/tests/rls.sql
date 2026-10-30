-- Checks the access rules and automatic actions of the init migration by acting as test
-- people. Run it on a database that has the migrations applied (local, or a project):
--   psql "<connection string>" -f supabase/tests/rls.sql
-- Everything happens in one transaction that is rolled back, so it leaves nothing behind.
-- Prints "All checks passed", or stops at the first "FAIL: …".

\set ON_ERROR_STOP on
\set QUIET on
begin;

-- Test helpers (rolled back with everything else) ------------------------------------

create schema inloop_test;
create table inloop_test.people (name text primary key, id uuid not null);
insert into inloop_test.people values
  ('arjun', '00000000-0000-0000-0000-000000000001'), -- Top Management
  ('meera', '00000000-0000-0000-0000-000000000002'), -- manager, reports to Arjun
  ('sanjay', '00000000-0000-0000-0000-000000000003'), -- manager, reports to Arjun
  ('ravi', '00000000-0000-0000-0000-000000000004'), -- employee, reports to Meera
  ('priya', '00000000-0000-0000-0000-000000000005'), -- employee, reports to Meera
  ('aman', '00000000-0000-0000-0000-000000000006'); -- employee, reports to Sanjay

create function inloop_test.uid(p_name text) returns uuid language sql stable as $$
  select id from inloop_test.people where name = p_name $$;
-- Tasks 1–4: 1 Meera → Ravi + Priya · 2 Ravi → himself · 3 Sanjay → Aman · 4 Arjun → Meera.
-- Later: 5 Meera → Priya (tags, dates) · 6 Arjun → Ravi, private.
create function inloop_test.task(p_n int) returns uuid language sql immutable as $$
  select ('10000000-0000-0000-0000-00000000000' || p_n)::uuid $$;
-- Chat messages made by the live-chat checks, by number: 1, 2, 3…
create function inloop_test.msg(p_n int) returns uuid language sql immutable as $$
  select ('40000000-0000-0000-0000-' || lpad(p_n::text, 12, '0'))::uuid $$;
-- Checklist items and time entries made by the checklist and time checks, by number.
create function inloop_test.item(p_n int) returns uuid language sql immutable as $$
  select ('50000000-0000-0000-0000-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function inloop_test.entry(p_n int) returns uuid language sql immutable as $$
  select ('60000000-0000-0000-0000-' || lpad(p_n::text, 12, '0'))::uuid $$;
-- One of those messages as the current person's task_thread shows it, or null.
create function inloop_test.shown(p_task int, p_msg int) returns jsonb language sql stable as $$
  select m from jsonb_array_elements(public.task_thread(inloop_test.task(p_task))->'messages') m
  where m->>'id' = inloop_test.msg(p_msg)::text $$;
-- Act as a signed-in person, the way the Data API does.
create function inloop_test.as_user(p_name text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', inloop_test.uid(p_name))::text, true),
    set_config('role', 'authenticated', true) $$;
-- Today in the company's timezone (the database itself runs on UTC).
create function inloop_test.today() returns date language sql stable as $$
  select (now() at time zone 'Asia/Kolkata')::date $$;
-- The test tasks the current person can see, by number, e.g. '124'.
create function inloop_test.visible() returns text language sql stable as $$
  select coalesce(string_agg(right(id::text, 1), '' order by id), '')
  from public.tasks where id::text like '10000000-%' $$;
create function inloop_test.ok(p_check boolean, p_what text) returns void language plpgsql as $$
begin
  if p_check is not true then
    raise exception 'FAIL: %', p_what;
  end if;
end $$;
-- p_why, when given: the refusal must be this one, so a check can't pass for the wrong reason.
create function inloop_test.refused(p_sql text, p_what text, p_why text default null) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'FAIL: % (it was allowed)', p_what;
exception when insufficient_privilege or check_violation or invalid_parameter_value then
  if sqlerrm <> p_why then
    raise exception 'FAIL: % (refused, but with "%")', p_what, sqlerrm;
  end if;
end $$;
grant usage on schema inloop_test to authenticated, anon;
grant select on inloop_test.people to authenticated, anon;
grant execute on all functions in schema inloop_test to authenticated, anon;

\o /dev/null

-- Visitors and the API get only what they need ---------------------------------------

select inloop_test.ok(not has_table_privilege('anon', 'public.tasks', 'select'), 'visitors can read tasks');
select inloop_test.ok(not has_function_privilege('anon', 'public.create_task(uuid, text, text, text, date, uuid[], date, text[], boolean)', 'execute'),
  'visitors can call functions');
select inloop_test.ok(not has_function_privilege('authenticated', 'private.send_due_reminders()', 'execute'),
  'people can run the reminder job');

-- Accounts and places ------------------------------------------------------------------

insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select id, name || '@inloop.test', jsonb_build_object('full_name', initcap(name)), now() from inloop_test.people;
select inloop_test.ok((select count(*) from public.profiles p join inloop_test.people t using (id)
  where p.role = 'employee' and p.manager_id is null and p.joined_at is not null) = 6,
  'every account gets an employee profile');

update public.profiles set role = 'top_management' where id = inloop_test.uid('arjun'); -- the bootstrap step

select inloop_test.as_user('arjun');
update public.profiles set role = 'manager', manager_id = inloop_test.uid('arjun')
where id in (inloop_test.uid('meera'), inloop_test.uid('sanjay'));
update public.profiles set manager_id = inloop_test.uid('meera') where id in (inloop_test.uid('ravi'), inloop_test.uid('priya'));
update public.profiles set manager_id = inloop_test.uid('sanjay') where id = inloop_test.uid('aman');
select inloop_test.ok((select count(*) from public.profiles p join inloop_test.people t using (id) where manager_id is not null) = 5,
  'Top Management places people');
select inloop_test.refused($$update public.profiles set manager_id = inloop_test.uid('priya') where id = inloop_test.uid('aman')$$,
  'an employee becomes someone''s manager');
select inloop_test.refused($$update public.profiles set role = 'employee' where id = inloop_test.uid('meera')$$,
  'a manager is demoted while people report to them');

select inloop_test.as_user('meera');
update public.profiles set role = 'top_management' where id = inloop_test.uid('meera');
select inloop_test.ok((select role from public.profiles where id = inloop_test.uid('meera')) = 'manager',
  'a manager promotes themselves');

-- Who can assign whom ------------------------------------------------------------------

select public.create_task(inloop_test.task(1), 'Q4 vendor report', '', 'high', inloop_test.today(),
  array[inloop_test.uid('ravi'), inloop_test.uid('priya')]);
select public.create_task(inloop_test.task(1), 'Q4 vendor report', '', 'high', inloop_test.today(),
  array[inloop_test.uid('priya'), inloop_test.uid('ravi')]); -- the same save again (people in any order) is fine
select inloop_test.refused($$select public.create_task(inloop_test.task(1), 'Q4 vendor report, again', '', 'low', null,
  array[inloop_test.uid('ravi')])$$, 'a retry with different details passes as saved');
select inloop_test.ok((select title from public.tasks where id = inloop_test.task(1)) = 'Q4 vendor report',
  'a retried create changes nothing');
select inloop_test.ok(exists (select 1 from public.assignable_people() where id = inloop_test.uid('aman')),
  'a manager may give a task to another team''s employee'); -- (the owner, 29 Oct 2026; more at the end)
select inloop_test.refused($$select public.create_task(gen_random_uuid(), 'x', '', 'low', null, array[inloop_test.uid('arjun')])$$,
  'a manager assigns Top Management');

select inloop_test.as_user('ravi');
select public.create_task(inloop_test.task(2), 'Ravi''s own task', '', 'low', null, array[inloop_test.uid('ravi')]);
select inloop_test.refused($$select public.create_task(gen_random_uuid(), 'x', '', 'low', null, array[inloop_test.uid('meera')])$$,
  'an employee assigns their manager');
select inloop_test.ok((select count(*) from public.assignable_people() where id in (inloop_test.uid('priya'), inloop_test.uid('aman'))) = 2,
  'an employee may give a task to another employee, on their team or not');
select inloop_test.refused(
  $$insert into public.task_assignees (task_id, user_id) values (inloop_test.task(2), inloop_test.uid('meera'))$$,
  'an employee assigns their manager straight through the table');

select inloop_test.as_user('sanjay');
select public.create_task(inloop_test.task(3), 'Warehouse audit', '', 'medium', null, array[inloop_test.uid('aman')]);
select inloop_test.as_user('arjun');
select public.create_task(inloop_test.task(4), 'Board pack', '', 'high', null, array[inloop_test.uid('meera')]);

select inloop_test.ok((select count(*) from public.task_assignees where task_id = inloop_test.task(1) and acknowledged_at is null) = 2,
  'new assignees start with "Got it" pending');
select inloop_test.ok((select acknowledged_at is not null from public.task_assignees where task_id = inloop_test.task(2)),
  'a self-assignment starts acknowledged');

-- Who sees which task ------------------------------------------------------------------

select inloop_test.ok(inloop_test.visible() = '1234', 'Top Management sees every task');
select inloop_test.as_user('meera');
select inloop_test.ok(inloop_test.visible() = '124', 'a manager sees their tasks and their reports'' tasks');
select inloop_test.as_user('sanjay');
select inloop_test.ok(inloop_test.visible() = '3', 'a manager sees only their own team''s tasks');
select inloop_test.as_user('ravi');
select inloop_test.ok(inloop_test.visible() = '12', 'an employee sees the tasks they created or are assigned to');
select inloop_test.as_user('aman');
select inloop_test.ok(inloop_test.visible() = '3', 'an employee sees only their own tasks');

-- People: photos, leave and workload ---------------------------------------------------

select inloop_test.as_user('ravi');
select public.set_my_avatar(inloop_test.uid('ravi') || '/10000000-0000-0000-0000-0000000000a1.jpg');
select inloop_test.refused($$select public.set_my_avatar(inloop_test.uid('priya') || '/10000000-0000-0000-0000-0000000000a1.jpg')$$,
  'someone points their photo at another person''s folder');
select inloop_test.refused($$select public.set_my_avatar(inloop_test.uid('ravi') || '/x"), url("https://evil.example/t.png')$$,
  'someone saves a photo path that breaks out of url()');
select public.set_away(inloop_test.uid('ravi'), inloop_test.today() + 3);
select inloop_test.refused($$select public.set_away(inloop_test.uid('priya'), inloop_test.today() + 3)$$,
  'an employee sets a colleague''s leave');
select inloop_test.as_user('meera');
select public.set_away(inloop_test.uid('priya'), inloop_test.today() + 5);
select inloop_test.refused($$select public.set_away(inloop_test.uid('aman'), inloop_test.today() + 5)$$,
  'a manager sets leave for another team');
select inloop_test.ok((select avatar_path = inloop_test.uid('ravi') || '/10000000-0000-0000-0000-0000000000a1.jpg' and away_until = inloop_test.today() + 3
  from public.profiles where id = inloop_test.uid('ravi')), 'people set their own photo and leave');
select inloop_test.ok((select away_until = inloop_test.today() + 5 from public.profiles where id = inloop_test.uid('priya')),
  'a manager sets their report''s leave');
select inloop_test.ok((select open_assigned = 2 and open_created = 1 and late = 0 from public.people() where id = inloop_test.uid('ravi')),
  'workload counts open, created and late tasks');
select inloop_test.as_user('sanjay');
select inloop_test.ok((select open_assigned = 0 from public.people() where id = inloop_test.uid('ravi')),
  'workload only counts tasks you can see');

-- Chat and files: creator and assignees only -----------------------------------------

select inloop_test.as_user('meera');
select inloop_test.ok(not exists (select 1 from public.messages where task_id = inloop_test.task(1)),
  'a new task starts with an empty chat');

select inloop_test.as_user('ravi');
select public.send_message(gen_random_uuid(), inloop_test.task(1), 'Draft is ready');
select public.send_message(gen_random_uuid(), inloop_test.task(1), '', p_files => jsonb_build_array(jsonb_build_object(
  'file_name', 'q4.xlsx', 'file_path', inloop_test.task(1) || '/f1/q4.xlsx', 'mime_type', 'application/vnd.ms-excel', 'size', 1200)));
select public.send_message(gen_random_uuid(), inloop_test.task(2), 'Note to self');
select inloop_test.refused($$select public.send_message(gen_random_uuid(), inloop_test.task(3), 'Hi')$$,
  'a non-member posts in a chat');
select inloop_test.refused(
  $$insert into public.messages (task_id, sender_id, body) values (inloop_test.task(1), inloop_test.uid('priya'), 'Hi')$$,
  'someone posts as another person');
select inloop_test.refused(
  $$insert into public.messages (task_id, sender_id, kind, body) values (inloop_test.task(1), inloop_test.uid('ravi'), 'activity', 'approved this task')$$,
  'someone writes an activity line');
select inloop_test.refused(
  $$insert into public.attachments (task_id, uploaded_by, file_name, file_path, mime_type, size)
    values (inloop_test.task(1), inloop_test.uid('ravi'), 'x.pdf', inloop_test.task(3) || '/f/x.pdf', 'application/pdf', 1)$$,
  'a file row points into another task''s folder');
select inloop_test.refused(
  $$select public.send_message(gen_random_uuid(), inloop_test.task(1), 'Big one', p_files => jsonb_build_array(jsonb_build_object(
    'file_name', 'big.mov', 'file_path', inloop_test.task(1) || '/f2/big.mov', 'mime_type', 'video/quicktime', 'size', 30000000)))$$,
  'a file over 25 MB');
select inloop_test.ok(private.is_task_member(private.task_of(inloop_test.task(1) || '/f1/q4.xlsx')),
  'members can use their task''s stored files');
select inloop_test.ok(not private.is_task_member(private.task_of(inloop_test.task(3) || '/f/x.pdf')),
  'people outside a task can''t use its stored files');
select inloop_test.ok(private.task_of('../secrets/x.pdf') is null, 'paths outside a task folder belong to no task');

select inloop_test.as_user('meera');
select inloop_test.ok((select count(*) from public.messages where task_id = inloop_test.task(1)) = 2, 'members read the chat');
select inloop_test.ok((select count(*) from public.attachments where task_id = inloop_test.task(1)) = 1, 'members see the files');
select inloop_test.ok(not exists (select 1 from public.messages where task_id = inloop_test.task(2)),
  'a manager sees a report''s task but not its chat');
do $$ begin
  perform public.send_message(gen_random_uuid(), inloop_test.task(2), 'Hello');
  raise exception 'FAIL: a manager posts in a report''s chat (it was allowed)';
exception when insufficient_privilege then
  if sqlerrm <> 'You’re not on this task any more.' then raise exception 'FAIL: unclear refusal: %', sqlerrm; end if;
end $$;
select inloop_test.as_user('arjun');
select inloop_test.ok(not exists (select 1 from public.messages where task_id = inloop_test.task(1)),
  'Top Management sees a task but not its chat');
select inloop_test.ok(not exists (select 1 from public.attachments where task_id = inloop_test.task(1)),
  'Top Management sees a task but not its files');
select inloop_test.ok(not private.is_task_member(private.task_of(inloop_test.task(1) || '/f1/q4.xlsx')),
  'Top Management can''t download a task''s files');

-- Status, review and "Got it" ----------------------------------------------------------

select inloop_test.as_user('ravi');
select inloop_test.refused($$update public.tasks set title = 'Renamed' where id = inloop_test.task(1)$$,
  'an assignee renames the task');
select inloop_test.refused($$update public.tasks set created_by = inloop_test.uid('ravi') where id = inloop_test.task(1)$$,
  'someone takes over a task');
update public.tasks set status = 'done' where id = inloop_test.task(1);
select inloop_test.ok((select status from public.tasks where id = inloop_test.task(1)) = 'in_review',
  'an assignee''s "done" goes to review');

select inloop_test.as_user('priya');
update public.task_assignees set acknowledged_at = now() where task_id = inloop_test.task(1); -- touches only her own row
select inloop_test.ok((select array_agg(user_id) from public.task_assignees where task_id = inloop_test.task(1) and acknowledged_at is not null)
  = array[inloop_test.uid('priya')], 'people tap "Got it" only for themselves');

select inloop_test.as_user('meera');
update public.tasks set status = 'done' where id = inloop_test.task(1);
select inloop_test.ok((select status = 'done' and completed_at is not null from public.tasks where id = inloop_test.task(1)),
  'the creator approves');
select inloop_test.as_user('ravi');
select inloop_test.refused($$update public.tasks set status = 'in_progress' where id = inloop_test.task(1)$$,
  'an assignee reopens an approved task');
select inloop_test.as_user('meera');
select inloop_test.ok((select array_agg(body order by body) from public.messages where task_id = inloop_test.task(1) and kind = 'activity')
  = array['approved this task', 'sent this for review', 'tapped Got it'], 'changes appear as activity lines');

-- Notifications ------------------------------------------------------------------------

-- Meera's one unread row for task 1: Ravi's two messages, his review request, Priya's "Got it".
select inloop_test.ok((select count = 4 and preview = 'Priya tapped Got it' from public.notifications
  where task_id = inloop_test.task(1) and kind = 'message' and read_at is null), 'chat activity collapses into one unread row');
select public.send_message(gen_random_uuid(), inloop_test.task(1), '@Priya can you check freight? @Aman too',
  p_mentions => array[inloop_test.uid('priya'), inloop_test.uid('aman')]);

select inloop_test.as_user('priya');
select inloop_test.ok(exists (select 1 from public.notifications where task_id = inloop_test.task(1) and kind = 'mention'),
  'mentioned members are notified');
select inloop_test.ok(not exists (select 1 from public.notifications where user_id <> inloop_test.uid('priya')),
  'people see only their own notifications');
update public.notifications set read_at = now() where user_id = inloop_test.uid('meera');
select inloop_test.as_user('aman');
select inloop_test.ok(not exists (select 1 from public.notifications where kind = 'mention'), 'mentions reach task members only');

select inloop_test.as_user('meera');
select inloop_test.ok(exists (select 1 from public.notifications where read_at is null), 'others can''t mark your notifications read');
select public.mark_task_read(inloop_test.task(1));
select inloop_test.ok(not exists (select 1 from public.notifications where task_id = inloop_test.task(1) and read_at is null),
  'opening a task clears its notifications');
select inloop_test.ok(exists (select 1 from public.task_reads where task_id = inloop_test.task(1) and user_id = inloop_test.uid('meera')),
  'opening a task records the read');

-- The daily reminder, run the way pg_cron runs it (no signed-in user)
reset role;
set local request.jwt.claims = '';
update public.tasks set due_date = (now() at time zone 'Asia/Kolkata')::date + 1 where id = inloop_test.task(3);
select private.send_due_reminders();
select private.send_due_reminders();
select inloop_test.ok((select count(*) from public.notifications where task_id = inloop_test.task(3) and kind = 'due_soon') = 1,
  'one due-tomorrow reminder per person a day');

-- New tasks: start dates, tags and private tasks ------------------------------------------

select inloop_test.as_user('meera');
select public.create_task(inloop_test.task(5), 'Vendor shortlist', '', 'low', inloop_test.today() + 7, array[inloop_test.uid('priya')],
  p_start_date => inloop_test.today(), p_tags => array['  Finance ', 'finance', 'Vendors', '', 'Legal ']);
select inloop_test.ok((select tags = array['Finance', 'Vendors', 'Legal'] and start_date = inloop_test.today()
  from public.tasks where id = inloop_test.task(5)), 'tags are trimmed, repeats dropped, and the start date kept');
select inloop_test.refused($$select public.create_task(gen_random_uuid(), 'x', '', 'low', inloop_test.today(),
  array[inloop_test.uid('priya')], p_start_date => inloop_test.today() + 1)$$, 'a start date after the due date');
select inloop_test.refused($$select public.create_task(gen_random_uuid(), 'x', '', 'low', null, array[inloop_test.uid('priya')],
  p_tags => array['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k'])$$, 'more than 10 tags');
select inloop_test.refused($$select public.create_task(gen_random_uuid(), 'x', '', 'low', null, array[inloop_test.uid('priya')],
  p_tags => array[repeat('x', 25)])$$, 'a tag longer than 24 characters');
select inloop_test.refused($$insert into public.tasks (id, title, created_by, tags)
  values (gen_random_uuid(), 'x', inloop_test.uid('meera'), array['Ops', 'ops'])$$, 'repeated tags straight through the table');
select inloop_test.refused($$insert into public.tasks (id, title, created_by, start_date, due_date)
  values (gen_random_uuid(), 'x', inloop_test.uid('meera'), inloop_test.today() + 1, inloop_test.today())$$,
  'dates out of order straight through the table');
select inloop_test.refused($$select public.create_task(gen_random_uuid(), 'x', '', 'low', null, array[inloop_test.uid('ravi')],
  p_private => true)$$, 'a manager makes a private task');
select inloop_test.refused($$insert into public.tasks (id, title, created_by, private)
  values (gen_random_uuid(), 'x', inloop_test.uid('meera'), true)$$, 'a manager makes a private task straight through the table');

select inloop_test.ok((select array_agg(full_name order by full_name) from public.assignable_people() where id in (select id from inloop_test.people))
    = array['Aman', 'Meera', 'Priya', 'Ravi', 'Sanjay'],
  'a manager''s assign list is the managers and employees, not Top Management');
select inloop_test.as_user('ravi');
select inloop_test.ok((select array_agg(full_name order by full_name) from public.assignable_people() where id in (select id from inloop_test.people))
    = array['Aman', 'Priya', 'Ravi'], 'an employee''s assign list is the employees');
select inloop_test.ok(not has_function_privilege('anon', 'public.assignable_people()', 'execute'), 'visitors list people');

select inloop_test.as_user('arjun');
select open_assigned as ravi_open from public.assignable_people() where id = inloop_test.uid('ravi') \gset
select public.create_task(inloop_test.task(6), 'Salary review', '', 'high', null, array[inloop_test.uid('ravi')], p_private => true);
select inloop_test.ok(inloop_test.visible() like '%6%', 'Top Management sees private tasks');
select inloop_test.ok((select open_assigned from public.assignable_people() where id = inloop_test.uid('ravi')) = :ravi_open + 1,
  'the assign list counts open work');
select inloop_test.as_user('ravi');
select inloop_test.ok(inloop_test.visible() like '%6%', 'the assignee sees a private task');
select inloop_test.as_user('meera');
select inloop_test.ok(inloop_test.visible() not like '%6%', 'a private task is hidden from the assignee''s manager');
select inloop_test.ok(not exists (select 1 from public.task_assignees where task_id = inloop_test.task(6)), 'and so are its people');
select inloop_test.ok((select open_assigned from public.assignable_people() where id = inloop_test.uid('ravi')) = :ravi_open,
  'and it doesn''t show in her view of his workload');

-- Main page: the list, the chat, stars, editing, asking for an update, reopening, the bin --

select inloop_test.as_user('ravi');
select inloop_test.ok((select string_agg(right(id::text, 1), '' order by id) from public.task_list() where id::text like '10000000-%')
  = inloop_test.visible(), 'the task list holds exactly the tasks you can see');
select inloop_test.ok((select latest->>'sender' from public.task_list() where id = inloop_test.task(1)) = 'Meera',
  'the list shows the latest message');
insert into public.task_stars (user_id, task_id) values (inloop_test.uid('ravi'), inloop_test.task(2));
select inloop_test.ok((select starred from public.task_list() where id = inloop_test.task(2)), 'your star shows in your list');
select inloop_test.refused($$insert into public.task_stars (user_id, task_id) values (inloop_test.uid('ravi'), inloop_test.task(3))$$,
  'starring a task you can''t see');
select inloop_test.refused($$insert into public.task_stars (user_id, task_id) values (inloop_test.uid('priya'), inloop_test.task(1))$$,
  'starring for someone else');
select inloop_test.as_user('priya');
select inloop_test.ok(not exists (select 1 from public.task_stars), 'stars are private');
select inloop_test.ok(jsonb_array_length(public.task_thread(inloop_test.task(1))->'messages') > 0, 'members get the chat');
select inloop_test.as_user('arjun');
select inloop_test.ok(jsonb_array_length(public.task_thread(inloop_test.task(1))->'messages') = 0, 'others get no chat');
select inloop_test.ok((select latest is null from public.task_list() where id = inloop_test.task(1)),
  'the latest message stays private to the task''s members');

select inloop_test.as_user('meera');
select public.update_task(inloop_test.task(5), 'Vendor shortlist', 'Three quotes', 'high', inloop_test.today(),
  inloop_test.today() + 7, array['Finance', ' finance ', 'Ops'], false, array[inloop_test.uid('priya')]); -- a later date goes through Extend (Phase 1 checks)
select inloop_test.ok((select tags = array['Finance', 'Ops'] and priority = 'high' and due_date = inloop_test.today() + 7
  from public.tasks where id = inloop_test.task(5)), 'the creator edits every field');
select inloop_test.refused($$select public.update_task(inloop_test.task(5), 'x', '', 'low', null, null, '{}', true,
  array[inloop_test.uid('priya')])$$, 'a manager makes a task private by editing it');
select inloop_test.as_user('priya');
select inloop_test.refused($$update public.tasks set tags = array['Moved'] where id = inloop_test.task(5)$$, 'an assignee changes the tags');
select inloop_test.refused($$update public.tasks set private = true where id = inloop_test.task(5)$$, 'an assignee makes a task private');

select inloop_test.as_user('meera'); -- Ravi's manager; task 2 is his own task
select public.ask_for_update(inloop_test.task(2));
select inloop_test.ok((select update_asked_at is not null from public.tasks where id = inloop_test.task(2)), 'a manager asks for an update');
select inloop_test.refused($$select public.ask_for_update(inloop_test.task(2))$$, 'asking again within the hour');
select inloop_test.as_user('ravi');
select inloop_test.ok(exists (select 1 from public.messages where task_id = inloop_test.task(2) and kind = 'activity'
  and body = 'asked for an update'), 'the ask shows in the chat');
select inloop_test.refused($$select public.ask_for_update(inloop_test.task(6))$$, 'an assignee asks themselves for an update');
select inloop_test.as_user('aman');
select inloop_test.refused($$select public.ask_for_update(inloop_test.task(2))$$, 'asking about a task you can''t see');

select inloop_test.as_user('priya');
select inloop_test.refused($$select public.reopen_task(inloop_test.task(1), 'Totals are off')$$, 'an assignee reopens');
select inloop_test.as_user('meera');
select inloop_test.refused($$select public.reopen_task(inloop_test.task(1), '  ')$$, 'reopening without saying why');
select public.reopen_task(inloop_test.task(1), 'The freight totals don''t match the sheet.');
select inloop_test.ok((select status = 'in_progress' from public.tasks where id = inloop_test.task(1))
  and exists (select 1 from public.messages where task_id = inloop_test.task(1) and kind = 'text'
    and body = 'The freight totals don''t match the sheet.'), 'reopening asks why and posts it in the chat');
update public.tasks set status = 'done' where id = inloop_test.task(1); -- approved again

select inloop_test.as_user('priya');
select inloop_test.refused($$select public.bin_task(inloop_test.task(5))$$, 'an assignee deletes a task');
select inloop_test.as_user('meera');
select inloop_test.refused($$delete from public.tasks where id = inloop_test.task(5)$$, 'deleting for good, skipping the bin');
select public.bin_task(inloop_test.task(5));
select inloop_test.refused($$select public.bin_task(inloop_test.task(5))$$, 'binning a task twice');
select public.send_message(gen_random_uuid(), inloop_test.task(5), 'Kept in the bin'); -- from a tab still open
select inloop_test.ok(exists (select 1 from public.task_list(true) where id = inloop_test.task(5))
  and not exists (select 1 from public.task_list() where id = inloop_test.task(5)), 'a deleted task moves to your bin');
select inloop_test.as_user('priya');
select inloop_test.ok(inloop_test.visible() not like '%5%', 'a binned task disappears for its assignees');
select inloop_test.ok(jsonb_array_length(public.task_thread(inloop_test.task(5))->'messages') = 0, 'and so does its chat');
select inloop_test.ok(not exists (select 1 from public.notifications where task_id = inloop_test.task(5) and preview like '%Kept in the bin%'),
  'and its chat previews stop');
select inloop_test.refused($$select public.restore_task(inloop_test.task(5))$$, 'an assignee restores it');
select inloop_test.as_user('arjun');
select inloop_test.ok(exists (select 1 from public.task_list(true) where id = inloop_test.task(5)), 'Top Management sees every bin');
select public.restore_task(inloop_test.task(5));
select inloop_test.refused($$select public.restore_task(inloop_test.task(5))$$, 'restoring a task that is back');
select inloop_test.as_user('priya');
select inloop_test.ok(inloop_test.visible() like '%5%', 'a restored task comes back');

-- Live chat: editing and deleting, voice notes, @ adding people -----------------------------

select inloop_test.ok(to_regclass('public.message_reactions') is null and to_regprocedure('private.can_react(uuid)') is null
  and to_regprocedure('private.reaction_touch()') is null, 'reactions are gone from Inlooop');

select inloop_test.as_user('ravi'); -- task 2 is his own: Meera, his manager, sees it but isn't in its chat
select public.send_message(inloop_test.msg(1), inloop_test.task(2), 'Draft numbers attached', p_files => jsonb_build_array(
  jsonb_build_object('file_name', 'draft.pdf', 'file_path', inloop_test.task(2) || '/m1/draft.pdf', 'mime_type', 'application/pdf', 'size', 900)));
update public.tasks set status = 'in_progress' where id = inloop_test.task(2); -- an activity line of his own
select inloop_test.refused($$select public.edit_message(id, 'x') from public.messages
  where task_id = inloop_test.task(2) and kind = 'activity' and sender_id = inloop_test.uid('ravi')$$, 'editing an activity line');
select public.edit_message(inloop_test.msg(1), 'Final numbers attached');
select inloop_test.ok(inloop_test.shown(2, 1)->>'body' = 'Final numbers attached' and inloop_test.shown(2, 1)->>'edited_at' is not null
  and inloop_test.shown(2, 1)->>'deleted_at' is null and (select updated_at is not null from public.messages where id = inloop_test.msg(1)),
  'the sender edits their message, marked edited, and the edit reaches the chat live');

select inloop_test.as_user('meera');
-- She asked for an update on task 2 above, and that now lets her read its chat and files (H010,
-- 20261026120000_update_asker_reads_chat.sql). Reading only, and a manager who has not asked still
-- reads nothing: both are checked where that change is.
select inloop_test.ok(inloop_test.visible() like '%2%' and inloop_test.shown(2, 1)->>'body' = 'Final numbers attached'
  and exists (select 1 from public.attachments where message_id = inloop_test.msg(1)),
  'a manager who asked for an update reads neither the messages nor the files of the task they asked about');
select inloop_test.refused($$select public.edit_message(inloop_test.msg(1), 'Changed')$$, 'someone outside the chat edits a message');
select inloop_test.refused($$select public.delete_message(inloop_test.msg(1))$$, 'someone outside the chat deletes a message');

reset role;
update public.messages set created_at = now() - interval '16 minutes' where id = inloop_test.msg(1); -- sent 16 minutes ago
select inloop_test.as_user('ravi');
select inloop_test.refused($$select public.edit_message(inloop_test.msg(1), 'Too late')$$, 'editing after 15 minutes');
select inloop_test.refused($$select public.delete_message(inloop_test.msg(1))$$, 'deleting after 15 minutes');

select public.send_message(inloop_test.msg(2), inloop_test.task(2), 'Wrong file, sorry', p_files => jsonb_build_array(
  jsonb_build_object('file_name', 'wrong.pdf', 'file_path', inloop_test.task(2) || '/m2/wrong.pdf', 'mime_type', 'application/pdf', 'size', 700)));
select public.send_message(inloop_test.msg(3), inloop_test.task(2), 'Ignore the one above', p_reply_to => inloop_test.msg(2));
select inloop_test.ok(public.delete_message(inloop_test.msg(2)) = array[inloop_test.task(2) || '/m2/wrong.pdf'],
  'deleting a message returns its stored files, for the server to remove');
reset role; -- straight at the tables, so rows the rules hide would still count
select inloop_test.ok((select body = '' and deleted_at is not null from public.messages where id = inloop_test.msg(2))
  and not exists (select 1 from public.attachments where message_id = inloop_test.msg(2)),
  'a deleted message keeps no text or files');
select inloop_test.as_user('ravi');
select inloop_test.ok((select m->>'body' = '' and m->>'deleted_at' is not null and m->'attachments' = '[]'
  from inloop_test.shown(2, 2) m)
  and inloop_test.shown(2, 3)->'reply_to' = jsonb_build_object('id', inloop_test.msg(2), 'sender_name', 'Ravi', 'body', '', 'deleted', true),
  'the chat keeps a placeholder, and a reply quotes it as deleted');
select inloop_test.ok(public.delete_message(inloop_test.msg(2)) = '{}', 'deleting it again changes nothing');
select inloop_test.refused($$select public.edit_message(inloop_test.msg(2), 'Back again')$$, 'editing a deleted message');

select inloop_test.as_user('priya'); -- task 5: Meera's, assigned to Priya
select public.send_message(inloop_test.msg(4), inloop_test.task(5), '@Meera Vendor B quoted 4.2 lakh',
  p_mentions => array[inloop_test.uid('meera')]);
select public.delete_message(inloop_test.msg(4));
select inloop_test.as_user('meera');
select inloop_test.ok((select latest->>'body' = 'Kept in the bin' from public.task_list() where id = inloop_test.task(5)),
  'a deleted message leaves the list');
reset role; -- everyone's bell
select inloop_test.ok((select mentions = '{}' from public.messages where id = inloop_test.msg(4))
  and not exists (select 1 from public.notifications
    where preview like '%4.2 lakh%' or (message_id = inloop_test.msg(4) and kind = 'mention'))
  and exists (select 1 from public.notifications where message_id = inloop_test.msg(4) and preview = 'Priya deleted a message'),
  'its mentions go, and no one''s bell keeps its text');
select inloop_test.as_user('priya');
select public.send_message(inloop_test.msg(5), inloop_test.task(5), 'Shortlist is redy');
select public.edit_message(inloop_test.msg(5), 'Shortlist is ready');
select inloop_test.as_user('meera');
select inloop_test.ok(exists (select 1 from public.notifications where task_id = inloop_test.task(5) and kind = 'message'
  and read_at is null and preview = 'Priya: Shortlist is ready'), 'the bell follows an edit');
select inloop_test.refused($$select public.edit_message(inloop_test.msg(5), 'Shortlist is late')$$,
  'the task''s creator edits someone else''s message');
select inloop_test.refused($$select public.delete_message(inloop_test.msg(5))$$, 'the task''s creator deletes someone else''s message');

select inloop_test.as_user('priya');
select public.send_message(inloop_test.msg(6), inloop_test.task(5), '', p_files => jsonb_build_array(jsonb_build_object(
  'file_name', 'Voice note.webm', 'file_path', inloop_test.task(5) || '/m6/voice.webm', 'mime_type', 'audio/webm;codecs=opus',
  'size', 48000, 'duration_ms', 42000)));
select inloop_test.ok((inloop_test.shown(5, 6)->'attachments'->0->>'duration_ms')::int = 42000
  and (select (latest->>'voice')::boolean from public.task_list() where id = inloop_test.task(5)),
  'a voice note keeps its length, and the list says it is one');
select inloop_test.refused($$select public.send_message(gen_random_uuid(), inloop_test.task(5), '', p_files => jsonb_build_array(
  jsonb_build_object('file_name', 'Voice note.webm', 'file_path', inloop_test.task(5) || '/m7/empty.webm', 'mime_type', 'audio/webm',
  'size', 10, 'duration_ms', 0)))$$, 'a voice note with no length');
select inloop_test.refused($$select public.send_message(gen_random_uuid(), inloop_test.task(5), '', p_files => jsonb_build_array(
  jsonb_build_object('file_name', 'notes.pdf', 'file_path', inloop_test.task(5) || '/m8/notes.pdf', 'mime_type', 'application/pdf',
  'size', 900, 'duration_ms', 5000)))$$, 'a voice note that isn''t a recording');

select inloop_test.as_user('meera'); -- on task 4 she is an assignee: Arjun made it
select inloop_test.refused($$select public.send_message(gen_random_uuid(), inloop_test.task(4), '@Ravi can you help?',
  p_mentions => array[inloop_test.uid('ravi')], p_add => array[inloop_test.uid('ravi')])$$,
  'an assignee adds someone to the task with @, even someone they may assign');
select inloop_test.refused($$select public.send_message(gen_random_uuid(), inloop_test.task(5), '@Arjun can you help?',
  p_mentions => array[inloop_test.uid('arjun')], p_add => array[inloop_test.uid('arjun')])$$,
  'the creator adds someone they can''t assign with @');
select inloop_test.refused($$select public.send_message(gen_random_uuid(), inloop_test.task(5), '@Ravi listen to this',
  p_mentions => array[inloop_test.uid('ravi')], p_add => array[inloop_test.uid('ravi')], p_files => jsonb_build_array(
  jsonb_build_object('file_name', 'Voice note.webm', 'file_path', inloop_test.task(5) || '/m9/long.webm', 'mime_type', 'audio/webm',
  'size', 96000, 'duration_ms', 120001)))$$, 'a voice note over 2 minutes');
select inloop_test.ok(not exists (select 1 from public.task_assignees where task_id = inloop_test.task(5) and user_id = inloop_test.uid('ravi')),
  'a send that fails adds no one');
select public.send_message(inloop_test.msg(7), inloop_test.task(5), '@Ravi can you check the quotes?',
  p_mentions => array[inloop_test.uid('ravi')], p_add => array[inloop_test.uid('ravi')]);
select public.send_message(inloop_test.msg(7), inloop_test.task(5), '@Ravi can you check the quotes?',
  p_mentions => array[inloop_test.uid('ravi')], p_add => array[inloop_test.uid('ravi')]); -- a retry
select inloop_test.ok(exists (select 1 from public.task_assignees where task_id = inloop_test.task(5) and user_id = inloop_test.uid('ravi')),
  'the creator''s @ adds someone they may assign');

select inloop_test.as_user('ravi'); -- (no "added" line: this file is one transaction, so its tasks count as new)
select inloop_test.ok((select count(*) from public.notifications where task_id = inloop_test.task(5) and kind = 'assigned') = 1
  and (select count(*) from public.notifications where task_id = inloop_test.task(5) and kind = 'mention') = 1
  and inloop_test.shown(5, 5) is not null, 'the person added joins once, is mentioned once, and reads the whole chat');
select inloop_test.refused($$select public.send_message(gen_random_uuid(), inloop_test.task(5), 'Re', p_reply_to => inloop_test.msg(1))$$,
  'replying in one chat to a message from another');
select inloop_test.refused($$insert into public.messages (task_id, sender_id, body, reply_to_id)
  values (inloop_test.task(5), inloop_test.uid('ravi'), 'Re', inloop_test.msg(1))$$,
  'replying in one chat to a message from another, straight through the table');
select public.send_message(inloop_test.msg(8), inloop_test.task(5), 'On it', p_reply_to => inloop_test.msg(7));
select inloop_test.ok(inloop_test.shown(5, 8)->'reply_to' = jsonb_build_object('id', inloop_test.msg(7), 'sender_name', 'Meera',
  'body', '@Ravi can you check the quotes?', 'deleted', false), 'a reply quotes a message in the same chat');

select inloop_test.ok((public.task_thread(inloop_test.task(5))->>'my_read_at')::timestamptz = (select created_at - interval '1 microsecond'
  from public.task_assignees where task_id = inloop_test.task(5) and user_id = inloop_test.uid('ravi')),
  'a chat you haven''t opened counts as unread from when you joined');
select public.mark_task_read(inloop_test.task(5));
select inloop_test.ok(public.task_thread(inloop_test.task(5))->>'my_read_at' is not null, 'the chat says when you last read it');
select inloop_test.ok((select array_agg(tablename::text order by tablename) from pg_publication_tables
  where pubname = 'supabase_realtime' and schemaname = 'public') = array['messages', 'notifications', 'task_reads'],
  'messages, read receipts and the bell are live; checklists and time are not');

reset role; -- the bin's clean-up removes a task for good, with no signed-in user
set local request.jwt.claims = '';
delete from public.tasks where id = inloop_test.task(5);
select inloop_test.ok(not exists (select 1 from public.messages where task_id = inloop_test.task(5)),
  'removing a task for good takes its chat with it');

-- Checklists and time ------------------------------------------------------------------------

select inloop_test.ok(not has_table_privilege('anon', 'public.checklist_items', 'select')
  and not has_table_privilege('anon', 'public.time_entries', 'select')
  and not has_function_privilege('anon', 'public.start_timer(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.save_checklist_item(uuid, uuid, text, text, uuid, date)', 'execute')
  and not has_function_privilege('authenticated', 'private.is_task_open(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'private.timer_minutes(timestamptz)', 'execute'),
  'visitors reach checklists or time, or people the helpers behind them');

select inloop_test.as_user('arjun'); -- task 4 is his, assigned to Meera
select public.save_checklist_item(inloop_test.item(1), inloop_test.task(4), '  Draft the agenda ',
  p_person => inloop_test.uid('meera'), p_due => inloop_test.today() + 2);
select public.save_checklist_item(inloop_test.item(1), inloop_test.task(4), '  Draft the agenda ',
  p_person => inloop_test.uid('meera'), p_due => inloop_test.today() + 2); -- a retried add
select public.save_checklist_item(inloop_test.item(2), inloop_test.task(4), 'Book the room', 'The big one, if it is free');
select public.save_checklist_item(inloop_test.item(3), inloop_test.task(4), 'Print the packs');
select public.save_checklist_item(inloop_test.item(3), inloop_test.task(4), 'Print 12 packs', p_person => inloop_test.uid('arjun'));
select inloop_test.ok((select array_agg(title order by created_at) from public.checklist_items where task_id = inloop_test.task(4))
  = array['Draft the agenda', 'Book the room', 'Print 12 packs'],
  'the creator adds and changes items, kept in the order added; a retried add adds once');
select inloop_test.refused($$select public.save_checklist_item(gen_random_uuid(), inloop_test.task(4), 'Ask Ravi',
  p_person => inloop_test.uid('ravi'))$$, 'an item for someone who isn''t on the task', 'Choose someone on this task.');
select inloop_test.refused($$select public.save_checklist_item(gen_random_uuid(), inloop_test.task(4), '   ')$$,
  'an item with no title', 'Give the item a title.');
select inloop_test.refused($$select public.save_checklist_item(inloop_test.item(1), inloop_test.task(6), 'Moved over')$$,
  'an item moved to another task', 'That item isn’t on this task.');
select inloop_test.refused($$insert into public.checklist_items (task_id, title) values (inloop_test.task(4), 'Sneaked in')$$,
  'adding an item straight through the table');

select inloop_test.as_user('meera'); -- an assignee on task 4
select public.save_checklist_item(inloop_test.item(9), inloop_test.task(4), 'Bring the projector', p_person => inloop_test.uid('meera'));
select public.save_checklist_item(inloop_test.item(2), inloop_test.task(4), 'Book any room', 'The big one, if it is free');
select public.delete_checklist_item(inloop_test.item(3));
select public.delete_checklist_item(inloop_test.item(3)); -- a retry
select inloop_test.ok((select array_agg(title order by created_at) from public.checklist_items where task_id = inloop_test.task(4))
  = array['Draft the agenda', 'Book any room', 'Bring the projector'],
  'an assignee adds, changes and removes items too, the creator''s included');
select public.tick_checklist_item(inloop_test.item(1), true);
reset role;
update public.checklist_items set done_at = now() - interval '1 hour' where id = inloop_test.item(1); -- ticked an hour ago
select inloop_test.as_user('meera');
select public.tick_checklist_item(inloop_test.item(1), true); -- a retried tap
select inloop_test.ok((select done_at = now() - interval '1 hour' from public.checklist_items where id = inloop_test.item(1)),
  'an assignee ticks an item off, and ticking it again keeps the first time');
select inloop_test.refused($$update public.checklist_items set done_at = null where id = inloop_test.item(1)$$,
  'ticking straight through the table');
select inloop_test.refused($$select public.tick_checklist_item(inloop_test.item(3), true)$$, 'ticking an item someone removed',
  'This item was removed.');
select inloop_test.ok((select jsonb_array_length(checklist) = 3 and progress = '{"done": 1, "total": 3}'
  and checklist->0->>'done' = 'true' and checklist->1->>'done' = 'false'
  and checklist->0->'assignee'->>'full_name' = 'Meera' and checklist->1->'assignee' = 'null'
  and checklist->0->>'due_date' = (inloop_test.today() + 2)::text and checklist->1->>'note' = 'The big one, if it is free'
  from public.task_list() where id = inloop_test.task(4)), 'the list carries the checklist, its people and dates, and its progress');
reset role; -- fill task 4's checklist up to 50 items
insert into public.checklist_items (task_id, title) select inloop_test.task(4), 'Step ' || n from generate_series(1, 47) n;
select inloop_test.as_user('meera');
select inloop_test.refused($$select public.save_checklist_item(gen_random_uuid(), inloop_test.task(4), 'One too many')$$,
  'a 51st item', 'A checklist holds up to 50 items.');
select public.save_checklist_item(inloop_test.item(9), inloop_test.task(4), 'Bring the projector and a cable',
  p_person => inloop_test.uid('meera'));
reset role;
select inloop_test.ok((select title from public.checklist_items where id = inloop_test.item(9)) = 'Bring the projector and a cable',
  'a full checklist takes no more items, but its items still change');
delete from public.checklist_items where task_id = inloop_test.task(4) and title like 'Step %';

select inloop_test.as_user('ravi'); -- task 2 is his own; Meera, his manager, sees it but isn't on it
select public.save_checklist_item(inloop_test.item(4), inloop_test.task(2), 'Collect the receipts', p_person => inloop_test.uid('ravi'));
select public.save_checklist_item(inloop_test.item(5), inloop_test.task(2), 'Fill in the claim form');
select public.tick_checklist_item(inloop_test.item(5), true);
select public.tick_checklist_item(inloop_test.item(5), false); -- and back on
select public.tick_checklist_item(inloop_test.item(4), true);
select inloop_test.as_user('meera');
select inloop_test.ok((select checklist = '[]' and progress = '{"done": 1, "total": 2}' from public.task_list() where id = inloop_test.task(2))
  and not exists (select 1 from public.checklist_items where task_id = inloop_test.task(2)),
  'a manager outside the task sees its progress, not its items');
select inloop_test.refused($$select public.tick_checklist_item(inloop_test.item(5), true)$$,
  'a manager outside the task ticks an item', 'Only the people on this task can change its checklist.');
select inloop_test.refused($$select public.save_checklist_item(inloop_test.item(5), inloop_test.task(2), 'Fill it in today')$$,
  'a manager outside the task changes an item', 'Only the people on this task can change its checklist.');
select inloop_test.refused($$select public.save_checklist_item(gen_random_uuid(), inloop_test.task(2), 'Ask accounts')$$,
  'a manager outside the task adds an item', 'Only the people on this task can change its checklist.');
select inloop_test.refused($$select public.delete_checklist_item(inloop_test.item(4))$$,
  'a manager outside the task removes an item', 'Only the people on this task can change its checklist.');
select inloop_test.as_user('arjun');
select inloop_test.ok((select checklist = '[]' and progress = '{"done": 1, "total": 2}' from public.task_list() where id = inloop_test.task(2)),
  'so does Top Management');
select inloop_test.as_user('sanjay');
select inloop_test.ok(not exists (select 1 from public.checklist_items)
  and private.checklist_progress(inloop_test.task(2)) = '{"done": 0, "total": 0}', 'people who can''t see a task learn nothing of its checklist');

select inloop_test.as_user('arjun'); -- task 6 is his private task for Ravi
select public.save_checklist_item(inloop_test.item(6), inloop_test.task(6), 'Pull last year''s numbers', p_person => inloop_test.uid('ravi'));
select inloop_test.as_user('meera');
select inloop_test.ok(private.checklist_progress(inloop_test.task(6)) = '{"done": 0, "total": 0}',
  'a private task''s checklist, progress included, stays hidden from the assignee''s manager');

reset role; -- an item from before task 1 was finished, for the checks below and the deactivation ones
insert into public.checklist_items (id, task_id, title, assignee_id)
values (inloop_test.item(7), inloop_test.task(1), 'Send the freight sheet', inloop_test.uid('ravi'));
select inloop_test.as_user('meera'); -- task 1 is hers, and done
select inloop_test.refused($$select public.save_checklist_item(gen_random_uuid(), inloop_test.task(1), 'One more thing')$$,
  'adding to a done task''s checklist', 'This task is done or in the bin, so its checklist can’t change.');
select inloop_test.refused($$select public.tick_checklist_item(inloop_test.item(7), true)$$,
  'ticking a done task''s checklist', 'This task is done or in the bin, so its checklist can’t change.');
select inloop_test.refused($$select public.delete_checklist_item(inloop_test.item(7))$$,
  'removing from a done task''s checklist', 'This task is done or in the bin, so its checklist can’t change.');

reset role; -- task 2 was made three days ago, so time can go on the days since
update public.tasks set created_at = now() - interval '3 days' where id = inloop_test.task(2);
select inloop_test.as_user('ravi');
select public.start_timer(inloop_test.task(2));
select public.start_timer(inloop_test.task(2)); -- a second tap
select inloop_test.ok((select count(*) from public.time_entries where user_id = inloop_test.uid('ravi')) = 1,
  'starting a running timer again changes nothing');
reset role;
update public.time_entries set started_at = now() - interval '90 minutes' where user_id = inloop_test.uid('ravi'); -- started 90 minutes ago
select inloop_test.as_user('ravi');
select public.start_timer(inloop_test.task(6));
select inloop_test.ok((select minutes = 90 from public.time_entries where task_id = inloop_test.task(2) and user_id = inloop_test.uid('ravi'))
  and (select task_id = inloop_test.task(6) from public.time_entries where user_id = inloop_test.uid('ravi') and minutes is null)
  and (select logged->>'running_since' is not null from public.task_list() where id = inloop_test.task(6)),
  'one timer at a time: starting one on another task stops the first, with its length');
select inloop_test.as_user('arjun'); -- task 6 is his
select inloop_test.ok((select logged = '{"total_min": 0, "mine_min": 0, "running_since": null}' from public.task_list()
  where id = inloop_test.task(6)), 'the list counts finished time only, and shows only your own running timer');
select inloop_test.as_user('ravi');
select public.stop_timer(inloop_test.task(6));
select public.stop_timer(inloop_test.task(6)); -- a retry
select inloop_test.ok((select minutes = 1 from public.time_entries where task_id = inloop_test.task(6)), 'a timer stopped at once counts a minute');
select public.start_timer(inloop_test.task(6));
reset role;
update public.time_entries set started_at = now() - interval '30 hours' -- forgotten overnight, and then some
where user_id = inloop_test.uid('ravi') and minutes is null;
select inloop_test.as_user('ravi');
select public.stop_timer(inloop_test.task(6));
select inloop_test.ok((select array_agg(minutes order by minutes) from public.time_entries where task_id = inloop_test.task(6))
  = array[1, 1440], 'a forgotten timer counts at most 24 hours');
-- And out again: a day now holds 24 hours in all (H016, 20261026120100_handover_day_timer.sql), and
-- those 24 were yesterday's, so the checks below would have no room to add time by hand. A timer
-- stopped by hand is still not counted against the day — stop_timer is left as it was.
reset role;
delete from public.time_entries where user_id = inloop_test.uid('ravi') and minutes = 1440;
reset role;
do $$ begin
  insert into public.time_entries (task_id, user_id)
  values (inloop_test.task(2), inloop_test.uid('ravi')), (inloop_test.task(6), inloop_test.uid('ravi'));
  raise exception 'FAIL: two timers run at once for one person (it was allowed)';
exception when unique_violation then null;
end $$;

select inloop_test.as_user('ravi');
select public.save_time(inloop_test.entry(1), inloop_test.task(2), inloop_test.today() - 1, 45); -- added by hand for yesterday
select public.save_time(inloop_test.entry(1), inloop_test.task(2), inloop_test.today() - 1, 50); -- corrected
select inloop_test.ok((select logged = '{"total_min": 140, "mine_min": 140, "running_since": null}' from public.task_list()
  where id = inloop_test.task(2)), 'the list shows the time logged, in all and by you');
select inloop_test.ok((select e->>'day' = (inloop_test.today() - 1)::text and (e->>'minutes')::int = 50 and e->'person'->>'full_name' = 'Ravi'
  from jsonb_array_elements(public.task_time(inloop_test.task(2))) e where e->>'id' = inloop_test.entry(1)::text),
  'time added by hand sits on its day, with who logged it');
select inloop_test.refused($$select public.save_time(gen_random_uuid(), inloop_test.task(2), inloop_test.today() + 1, 30)$$,
  'time on a day still to come', 'Choose a day up to today.');
select inloop_test.refused($$select public.save_time(gen_random_uuid(), inloop_test.task(2), inloop_test.today() - 4, 30)$$,
  'time on a day before the task was made',
  'Choose a day from ' || to_char(inloop_test.today() - 3, 'FMDD Mon') || ', when this task was made, up to today.');
select inloop_test.refused($$select public.save_time(gen_random_uuid(), inloop_test.task(2), inloop_test.today(), 1441)$$,
  'more than a day in one entry', 'Log between 1 minute and 24 hours at a time.');
select inloop_test.refused($$select public.save_time(gen_random_uuid(), inloop_test.task(2), inloop_test.today(), 0)$$,
  'no time at all', 'Log between 1 minute and 24 hours at a time.');
select inloop_test.refused($$select public.save_time(inloop_test.entry(1), inloop_test.task(6), inloop_test.today(), 50)$$,
  'moving time to another task', 'You can only change your own time.');
select inloop_test.refused($$insert into public.time_entries (task_id, user_id, minutes)
  values (inloop_test.task(2), inloop_test.uid('ravi'), 600)$$, 'logging time straight through the table');
select inloop_test.refused($$select public.start_timer(inloop_test.task(1))$$, 'a timer on a done task',
  'This task is done or in the bin, so its time can’t change.');
select inloop_test.refused($$select public.save_time(gen_random_uuid(), inloop_test.task(1), inloop_test.today(), 30)$$,
  'time on a done task', 'This task is done or in the bin, so its time can’t change.');

select inloop_test.as_user('meera'); -- Ravi's manager again
select inloop_test.ok((select logged = '{"total_min": 140, "mine_min": 0, "running_since": null}' from public.task_list()
  where id = inloop_test.task(2)) and jsonb_array_length(public.task_time(inloop_test.task(2))) = 2,
  'a manager sees the hours on a report''s task, in all and entry by entry');
select inloop_test.refused($$select public.start_timer(inloop_test.task(2))$$, 'a manager starts a timer on a task they aren''t on',
  'Only the people on this task can log time on it.');
select inloop_test.refused($$select public.save_time(gen_random_uuid(), inloop_test.task(2), inloop_test.today(), 30)$$,
  'a manager logs time on a task they aren''t on', 'Only the people on this task can log time on it.');
select inloop_test.ok(public.task_time(inloop_test.task(6)) = '[]'
  and not exists (select 1 from public.time_entries where task_id = inloop_test.task(6)),
  'a private task''s hours stay hidden from the assignee''s manager');
select inloop_test.as_user('arjun'); -- Top Management, and task 6 is his
select inloop_test.ok((select logged->>'total_min' = '140' from public.task_list() where id = inloop_test.task(2))
  and (select logged->>'total_min' = '1' from public.task_list() where id = inloop_test.task(6))
  and jsonb_array_length(public.task_time(inloop_test.task(6))) = 1, 'Top Management sees the hours on every task');
select inloop_test.as_user('sanjay');
select inloop_test.ok(public.task_time(inloop_test.task(2)) = '[]' and not exists (select 1 from public.time_entries),
  'people who can''t see a task learn nothing of its time');

select inloop_test.as_user('arjun');
select public.save_time(inloop_test.entry(2), inloop_test.task(4), inloop_test.today(), 30);
select inloop_test.as_user('meera'); -- on task 4 too
select inloop_test.refused($$select public.save_time(inloop_test.entry(2), inloop_test.task(4), inloop_test.today(), 300)$$,
  'changing someone else''s time', 'You can only change your own time.');
select inloop_test.refused($$select public.delete_time(inloop_test.entry(2))$$, 'removing someone else''s time',
  'You can only change your own time.');
select public.save_time(inloop_test.entry(3), inloop_test.task(4), inloop_test.today(), 20);
select public.delete_time(inloop_test.entry(3));
select public.delete_time(inloop_test.entry(3)); -- a retry
select inloop_test.ok((select logged = '{"total_min": 30, "mine_min": 0, "running_since": null}' from public.task_list()
  where id = inloop_test.task(4)) and (select minutes = 30 from public.time_entries where id = inloop_test.entry(2)),
  'people change and remove only their own time');
select public.start_timer(inloop_test.task(4));
select inloop_test.as_user('arjun');
select public.start_timer(inloop_test.task(4));
select inloop_test.as_user('meera');
update public.tasks set status = 'done' where id = inloop_test.task(4); -- her Done sends it for review
select inloop_test.ok((select status = 'in_review' from public.tasks where id = inloop_test.task(4))
  and (select count(*) from public.time_entries where task_id = inloop_test.task(4)) = 3
  and not exists (select 1 from public.time_entries where task_id = inloop_test.task(4) and minutes is null),
  'sending a task for review stops every timer on it');
select inloop_test.as_user('arjun');
select public.start_timer(inloop_test.task(4)); -- in review is still open: time spent reviewing it, say
update public.tasks set status = 'done' where id = inloop_test.task(4); -- approved
select inloop_test.ok((select count(*) from public.time_entries where task_id = inloop_test.task(4)) = 4
  and not exists (select 1 from public.time_entries where task_id = inloop_test.task(4) and minutes is null),
  'approving a task stops its timers');
select inloop_test.as_user('meera');
select inloop_test.refused($$select public.tick_checklist_item(inloop_test.item(2), true)$$,
  'ticking an approved task''s checklist', 'This task is done or in the bin, so its checklist can’t change.');
select inloop_test.refused($$select public.delete_time(id) from public.time_entries
  where task_id = inloop_test.task(4) and user_id = inloop_test.uid('meera')$$,
  'removing your time from an approved task', 'This task is done or in the bin, so its time can’t change.');
select inloop_test.as_user('arjun');
select public.reopen_task(inloop_test.task(4), 'Add the appendix too.');
select inloop_test.as_user('meera');
select public.tick_checklist_item(inloop_test.item(2), true);
select inloop_test.ok((select progress = '{"done": 2, "total": 3}' from public.task_list() where id = inloop_test.task(4)),
  'reopening a task opens its checklist and time again');

-- Ravi has an item but no time on it, so he can be taken off; Priya's timer is running, so she can't
-- (20261027090100_keep_workers.sql). Meera, who gave it, is on it too.
select public.create_task(inloop_test.task(7), 'Office move', '', 'medium', null,
  array[inloop_test.uid('ravi'), inloop_test.uid('priya'), inloop_test.uid('meera')]);
select public.save_checklist_item(inloop_test.item(8), inloop_test.task(7), 'Label the boxes', p_person => inloop_test.uid('ravi'));
select public.start_timer(inloop_test.task(7));
select inloop_test.as_user('priya');
select public.start_timer(inloop_test.task(7));
select public.stop_timer(inloop_test.task(7));
select inloop_test.ok((select array_agg(minutes is null order by user_id) from public.time_entries where task_id = inloop_test.task(7))
  = array[true, false], 'stopping your timer leaves the others'' running'); -- Meera's, Priya's
select public.start_timer(inloop_test.task(7));
select inloop_test.as_user('meera');
select inloop_test.refused($$select public.update_task(inloop_test.task(7), 'Office move', '', 'medium', null, null, '{}', false,
    array[inloop_test.uid('ravi'), inloop_test.uid('meera')])$$,
  'the giver takes off someone whose timer is running on it');
select public.update_task(inloop_test.task(7), 'Office move', '', 'medium', null, null, '{}', false,
  array[inloop_test.uid('priya'), inloop_test.uid('meera')]);
select inloop_test.ok((select assignee_id is null from public.checklist_items where id = inloop_test.item(8))
  and (select count(*) = 2 from public.time_entries where task_id = inloop_test.task(7) and minutes is null),
  'someone taken off a task keeps its items, or the others'' timers stop');
select public.bin_task(inloop_test.task(7));
select inloop_test.ok(not exists (select 1 from public.time_entries where task_id = inloop_test.task(7) and minutes is null),
  'binning a task stops its timers');
select inloop_test.refused($$select public.save_checklist_item(gen_random_uuid(), inloop_test.task(7), 'Pack the files')$$,
  'changing a binned task''s checklist', 'This task is done or in the bin, so its checklist can’t change.');
select inloop_test.refused($$select public.start_timer(inloop_test.task(7))$$,
  'a timer on a binned task', 'This task is done or in the bin, so its time can’t change.');
reset role; -- the bin's clean-up, with no signed-in user
set local request.jwt.claims = '';
delete from public.tasks where id = inloop_test.task(7);
select inloop_test.ok(not exists (select 1 from public.checklist_items where task_id = inloop_test.task(7))
  and not exists (select 1 from public.time_entries where task_id = inloop_test.task(7)),
  'removing a task for good takes its checklist and time with it');

select inloop_test.as_user('ravi');
select public.start_timer(inloop_test.task(2)); -- still running when he is deactivated below

-- Deactivating someone -------------------------------------------------------------------

select inloop_test.as_user('meera');
select inloop_test.refused($$select public.deactivate_user(inloop_test.uid('ravi'), inloop_test.uid('priya'))$$,
  'a manager deactivates someone');
select inloop_test.as_user('arjun');
select inloop_test.refused($$select public.deactivate_user(inloop_test.uid('arjun'), inloop_test.uid('meera'))$$,
  'Top Management deactivates themselves');
select public.deactivate_user(inloop_test.uid('ravi'), inloop_test.uid('priya'));
reset role; -- straight at the tables
select inloop_test.ok(not exists (select 1 from public.time_entries where user_id = inloop_test.uid('ravi') and minutes is null)
  and (select count(*) from public.time_entries where user_id = inloop_test.uid('ravi') and task_id = inloop_test.task(2)) = 3,
  'a deactivated person''s timer stops, and the time they logged stays theirs');
select inloop_test.ok((select assignee_id from public.checklist_items where id = inloop_test.item(4)) = inloop_test.uid('priya')
  and (select assignee_id from public.checklist_items where id = inloop_test.item(6)) = inloop_test.uid('arjun')
  and (select assignee_id from public.checklist_items where id = inloop_test.item(7)) = inloop_test.uid('ravi'),
  'their checklist items go with their open work (private work back to its creator); finished work keeps them');
select inloop_test.as_user('arjun');
select inloop_test.ok((select created_by from public.tasks where id = inloop_test.task(2)) = inloop_test.uid('priya'),
  'their open tasks move to the replacement');
select inloop_test.ok((select array_agg(user_id) from public.task_assignees where task_id = inloop_test.task(2)) = array[inloop_test.uid('priya')],
  'their open assignments move to the replacement');
select inloop_test.ok(exists (select 1 from public.task_assignees where task_id = inloop_test.task(1) and user_id = inloop_test.uid('ravi')),
  'finished work keeps its history');
select inloop_test.ok((select array_agg(user_id) from public.task_assignees where task_id = inloop_test.task(6)) = array[inloop_test.uid('arjun')],
  'private work goes back to its creator, not to whoever takes over');
select inloop_test.as_user('priya');
select inloop_test.ok(inloop_test.visible() not like '%6%', 'so the replacement doesn''t see it');
select inloop_test.as_user('arjun');

select inloop_test.as_user('meera'); -- task 1 is hers: done, with Ravi still on it
select public.reopen_task(inloop_test.task(1), 'The freight sheet needs one more pass.');
select public.save_checklist_item(inloop_test.item(7), inloop_test.task(1), 'Send the freight sheet again',
  p_person => inloop_test.uid('ravi'));
select inloop_test.refused($$select public.save_checklist_item(gen_random_uuid(), inloop_test.task(1), 'Check the totals',
  p_person => inloop_test.uid('ravi'))$$, 'a new item for someone who has left', 'Choose someone on this task.');
select inloop_test.ok((select title = 'Send the freight sheet again' and assignee_id = inloop_test.uid('ravi')
  from public.checklist_items where id = inloop_test.item(7)), 'an item whose person has left still changes, keeping them');

select inloop_test.as_user('ravi'); -- their session can still be valid for up to an hour
select inloop_test.ok(inloop_test.visible() = '' and not exists (select 1 from public.profiles)
  and not exists (select 1 from public.notifications), 'a deactivated person sees nothing');
select inloop_test.refused($$select public.create_task(gen_random_uuid(), 'x', '', 'low', null, array[inloop_test.uid('ravi')])$$,
  'a deactivated person creates a task');

-- Chat style: each person's own -------------------------------------------------------------------

select inloop_test.ok(not has_function_privilege('anon', 'public.set_my_chat_style(text, text, text)', 'execute')
  and not has_function_privilege('anon', 'public.my_chat_style()', 'execute')
  and not has_function_privilege('anon', 'public.team_overview(date, date)', 'execute'),
  'visitors change a chat style or read the team overview');
select inloop_test.as_user('ravi'); -- deactivated above
select inloop_test.refused($$select public.set_my_chat_style('dusk', 'none')$$, 'a deactivated person changes their chat style',
  'You can only change your own chat.');

select inloop_test.as_user('priya');
select inloop_test.ok((select (chat_theme, chat_bg, chat_bg_path) is not distinct from ('inloop', 'none', null::text)
  from public.my_chat_style()), 'everyone starts on the Inlooop theme with no background');
select public.set_my_chat_style('midnight', 'lotus');
select inloop_test.ok((select chat_theme = 'midnight' and chat_bg = 'lotus' and chat_bg_path is null from public.my_chat_style()),
  'people pick a theme and one of the photos that ship with the app');
select inloop_test.refused($$select public.set_my_chat_style('neon', 'none')$$, 'a theme that doesn''t exist',
  'Choose one of the chat themes.');
select inloop_test.refused($$select public.set_my_chat_style('notebook', 'none')$$, 'the retired Notebook theme',
  'Choose one of the chat themes.');
select public.set_my_chat_style('prism', 'lotus');
select inloop_test.ok((select chat_theme = 'prism' from public.my_chat_style()), 'people pick Prism, the theme that replaced Notebook');
select public.set_my_chat_style('midnight', 'lotus');
select inloop_test.refused($$select public.set_my_chat_style('inloop', 'beach')$$, 'a background that doesn''t exist',
  'Choose one of the chat backgrounds.');
select inloop_test.refused($$select public.set_my_chat_style('inloop', 'own')$$, 'their own background without a photo',
  'Add a photo to use your own background.');
select inloop_test.refused($$select public.set_my_chat_style('inloop', 'sea',
  inloop_test.uid('priya') || '/chat-bg-20000000-0000-0000-0000-000000000001.jpg')$$,
  'a photo with a background that ships with the app', 'Only your own background takes a photo.');
select inloop_test.refused($$select public.set_my_chat_style('inloop', 'own',
  inloop_test.uid('aman') || '/chat-bg-20000000-0000-0000-0000-000000000001.jpg')$$,
  'a photo from someone else''s folder', 'You can only use a photo from your own folder.');
select inloop_test.refused($$select public.set_my_chat_style('inloop', 'own',
  inloop_test.uid('priya') || '/x"), url("https://evil.example/t.png')$$,
  'a photo path that breaks out of url()', 'That photo can’t be used. Add it again.');
select inloop_test.refused($$select public.set_my_chat_style('inloop', 'own',
  inloop_test.uid('priya') || '/20000000-0000-0000-0000-000000000001.jpg')$$,
  'a profile photo as the chat background', 'That photo can’t be used. Add it again.');
select inloop_test.ok((select chat_theme = 'midnight' and chat_bg = 'lotus' from public.my_chat_style()),
  'a refused change changes nothing');

select public.set_my_chat_style('forest', 'own', inloop_test.uid('priya') || '/chat-bg-20000000-0000-0000-0000-000000000001.jpg');
select inloop_test.ok(public.set_my_chat_style('forest', 'own',
  inloop_test.uid('priya') || '/chat-bg-20000000-0000-0000-0000-000000000001.jpg') is null,
  'saving the same style again replaces no photo');
select inloop_test.ok(public.set_my_chat_style('dusk', 'own', inloop_test.uid('priya') || '/chat-bg-20000000-0000-0000-0000-000000000002.jpg')
  = inloop_test.uid('priya') || '/chat-bg-20000000-0000-0000-0000-000000000001.jpg',
  'a new photo hands back the one it replaced, for the app to remove');
select inloop_test.ok((select chat_theme = 'dusk' and chat_bg = 'own'
  and chat_bg_path = inloop_test.uid('priya') || '/chat-bg-20000000-0000-0000-0000-000000000002.jpg' from public.my_chat_style()),
  'people use a photo of their own, from their own folder');

select inloop_test.as_user('aman');
select inloop_test.ok((select chat_theme = 'inloop' and chat_bg = 'none' from public.my_chat_style()),
  'someone else''s choice leaves your chat as it was');
select inloop_test.refused($$select chat_bg_path from public.profiles where id = inloop_test.uid('priya')$$,
  'reading someone''s chat background');
select inloop_test.refused($$select chat_theme from public.profiles$$, 'reading people''s chat themes');
select inloop_test.ok((select full_name = 'Priya' and role = 'employee' from public.profiles where id = inloop_test.uid('priya')),
  'the rest of a profile reads as before');
select inloop_test.as_user('arjun');
select inloop_test.refused($$update public.profiles set chat_theme = 'sky' where id = inloop_test.uid('priya')$$,
  'Top Management changes someone''s chat style');
reset role; -- the table itself keeps the rules too
select inloop_test.refused($$update public.profiles set chat_bg = 'own' where id = inloop_test.uid('aman')$$,
  'an own background with no photo, straight in the table');
select inloop_test.refused($$update public.profiles set chat_bg = 'own',
  chat_bg_path = inloop_test.uid('priya') || '/chat-bg-20000000-0000-0000-0000-000000000003.jpg' where id = inloop_test.uid('aman')$$,
  'a photo from another person''s folder, straight in the table');

-- Team overview ----------------------------------------------------------------------------------

select inloop_test.as_user('arjun');
select inloop_test.ok((select array_agg(o.full_name order by o.full_name) from public.team_overview() o join inloop_test.people t using (id))
  = array['Aman', 'Meera', 'Priya', 'Sanjay']
  and (select count(*) from public.team_overview()) = (select count(*) from public.profiles where deactivated_at is null) - 1,
  'Top Management''s overview has everyone active but themselves');
select inloop_test.as_user('meera');
select inloop_test.ok((select array_agg(full_name) from public.team_overview()) = array['Priya'],
  'a manager''s overview has their reports, without anyone who left');
select inloop_test.as_user('sanjay');
select inloop_test.ok((select array_agg(full_name) from public.team_overview()) = array['Aman'], 'and only their own reports');
select inloop_test.as_user('priya');
select inloop_test.ok(not exists (select 1 from public.team_overview()), 'an employee''s overview is empty');

select inloop_test.as_user('sanjay'); -- Aman reports to him; so far Aman has task 3, due tomorrow
select public.create_task(inloop_test.task(5), 'Stock count', '', 'high', inloop_test.today() - 2, array[inloop_test.uid('aman')]);
select public.create_task(inloop_test.task(7), 'Shelf labels', '', 'low', null, array[inloop_test.uid('aman')]);
select public.create_task(inloop_test.task(8), 'Old supplier list', '', 'low', inloop_test.today() - 1, array[inloop_test.uid('aman')]);
select public.set_away(inloop_test.uid('aman'), inloop_test.today() + 2);
select inloop_test.as_user('arjun');
select public.create_task(inloop_test.task(9), 'Pay review', '', 'high', inloop_test.today() - 1, array[inloop_test.uid('aman')],
  p_private => true);
select inloop_test.as_user('aman');
select public.save_time(inloop_test.entry(10), inloop_test.task(5), inloop_test.today(), 45);
update public.tasks set status = 'done' where id in (inloop_test.task(5), inloop_test.task(7)); -- both go for review
select public.save_time(inloop_test.entry(11), inloop_test.task(8), inloop_test.today(), 60);
select public.save_time(inloop_test.entry(12), inloop_test.task(9), inloop_test.today(), 20);
select public.start_timer(inloop_test.task(9));
select inloop_test.as_user('sanjay');
update public.tasks set status = 'done' where id = inloop_test.task(7); -- approved
select public.bin_task(inloop_test.task(8));
reset role; -- tasks Aman finished 6 and 7 days ago, and time from 7 days ago, straight into the tables
with t as (
  insert into public.tasks (title, created_by, status, completed_at)
  values ('Last week''s audit', inloop_test.uid('sanjay'), 'done', now() - interval '6 days'),
    ('The audit before', inloop_test.uid('sanjay'), 'done', now() - interval '7 days')
  returning id)
insert into public.task_assignees (task_id, user_id) select id, inloop_test.uid('aman') from t;
insert into public.time_entries (task_id, user_id, started_at, minutes)
values (inloop_test.task(3), inloop_test.uid('aman'), now() - interval '7 days', 120);
-- Given to him before he finished them, as in life: in this one transaction task 7 was given and
-- approved at the same moment, and these were put straight in finished (a card counts done work only
-- once it was theirs, 20261027100000_qa_fixes_3.sql).
update public.task_assignees a set created_at = t.completed_at - interval '1 day'
from public.tasks t where t.id = a.task_id and a.user_id = inloop_test.uid('aman') and t.completed_at <= a.created_at;

-- Open: 3, 5 (in review, 2 days late), 9 (private, a day late). Done in the last 7 days: 7 and the one
-- from 6 days ago. Time this week: 45 on 5 and 20 on 9; the timer just started on 9 counts for nothing
-- until it stops. Task 8 is in the bin: it no longer counts as open or overdue, but Aman's hour on it
-- does (done work always counts, the owner, 27 Oct: deleting a task can't take someone's work away).
select inloop_test.as_user('arjun');
select inloop_test.ok((select (open_assigned, in_review, done_7d, overdue, minutes_7d, running) = (3, 1, 2, 2, 125, true)
  from public.team_overview() where id = inloop_test.uid('aman')),
  'Top Management''s card counts open, in-review, recently done and overdue work, and this week''s time, with work in the bin');
select inloop_test.as_user('sanjay');
select inloop_test.ok((select (open_assigned, in_review, done_7d, overdue, minutes_7d, running, away_until)
  = (2, 1, 2, 1, 105, false, inloop_test.today() + 2) from public.team_overview() where id = inloop_test.uid('aman')),
  'a manager''s card leaves out a private task, its time and its timer, and shows the leave');
-- H016/H017 (docs/qa/BUGS.md, 26 Oct 2026): the card's hours are finished time, so they say what the
-- person's own KPI page says however long a timer has been left running. The badge still shows it.
reset role; -- Aman's timer has run for 90 minutes
update public.time_entries set started_at = now() - interval '90 minutes' where user_id = inloop_test.uid('aman') and minutes is null;
select inloop_test.as_user('arjun');
select inloop_test.ok((select (minutes_7d, running) = (45 + 20 + 60, true) from public.team_overview() where id = inloop_test.uid('aman')),
  'a running timer counts in the card''s hours');
reset role; -- and then is forgotten for 30 hours
update public.time_entries set started_at = now() - interval '30 hours' where user_id = inloop_test.uid('aman') and minutes is null;
select inloop_test.as_user('arjun');
select inloop_test.ok((select (minutes_7d, running) = (45 + 20 + 60, true) from public.team_overview() where id = inloop_test.uid('aman')),
  'a timer forgotten for 30 hours counts in the card''s hours');

-- The period on the cards (the owner, 24 Oct 2026: "PROVIDE ME FILTER FOR Week/month/year"). Aman's
-- done work and hours over a week, a month and a year; open, in review, overdue and the running timer
-- are about now, so the period never moves them.
reset role; -- one more task of his, finished 200 days ago, and 200 minutes logged that day
with t as (
  insert into public.tasks (title, created_by, status, completed_at)
  values ('Last year''s stocktake', inloop_test.uid('sanjay'), 'done', now() - interval '200 days')
  returning id)
insert into public.task_assignees (task_id, user_id, created_at) select id, inloop_test.uid('aman'), now() - interval '201 days' from t;
insert into public.time_entries (task_id, user_id, started_at, minutes)
values (inloop_test.task(3), inloop_test.uid('aman'), now() - interval '200 days', 200);
select inloop_test.as_user('arjun');
-- A week: task 7 and the audit of 6 days ago; 45 + 20 today, and the hour on task 8 in the bin (work done
-- counts); the forgotten timer counts for nothing.
select inloop_test.ok((select (done_7d, minutes_7d, open_assigned, in_review, overdue, running)
    = (2, 45 + 20 + 60, 3, 1, 2, true)
  from public.team_overview(inloop_test.today() - 6, inloop_test.today()) where id = inloop_test.uid('aman')),
  'a card counts the done work and the hours of a week');
select inloop_test.ok((select (done_7d, minutes_7d) = (2, 45 + 20 + 60)
  from public.team_overview() where id = inloop_test.uid('aman')),
  'and with no period asked for, that same week');
-- A month: also the audit before it, 7 days ago, and the 120 minutes of that day.
select inloop_test.ok((select (done_7d, minutes_7d, open_assigned, in_review, overdue, running)
    = (3, 45 + 20 + 60 + 120, 3, 1, 2, true)
  from public.team_overview(inloop_test.today() - 29, inloop_test.today()) where id = inloop_test.uid('aman')),
  'a month counts more done work and more hours, and leaves open, in review and overdue as they are');
-- A year: also the stocktake of 200 days ago and its 200 minutes.
select inloop_test.ok((select (done_7d, minutes_7d, open_assigned, in_review, overdue, running)
    = (4, 45 + 20 + 60 + 120 + 200, 3, 1, 2, true)
  from public.team_overview(inloop_test.today() - 364, inloop_test.today()) where id = inloop_test.uid('aman')),
  'and a year more again');
-- A period that ended before any of it: nothing done, no hours, and the timer still running now.
select inloop_test.ok((select (done_7d, minutes_7d, open_assigned, in_review, overdue, running)
    = (0, 0, 3, 1, 2, true)
  from public.team_overview(inloop_test.today() - 500, inloop_test.today() - 400) where id = inloop_test.uid('aman')),
  'a period with nothing in it counts no done work and no hours');
select inloop_test.as_user('sanjay'); -- and the period doesn't widen what a manager may count
select inloop_test.ok((select (done_7d, minutes_7d, overdue) = (4, 45 + 60 + 120 + 200, 1)
  from public.team_overview(inloop_test.today() - 364, inloop_test.today()) where id = inloop_test.uid('aman')),
  'a year on a manager''s card still leaves out a private task, its time and its timer');
select inloop_test.as_user('priya');
select inloop_test.ok(not exists (select 1 from public.team_overview(inloop_test.today() - 364, inloop_test.today())),
  'and an employee''s overview is empty whatever the period');

reset role;
\o

-- The bell ----------------------------------------------------------------------------------------
-- Task B: Meera's, for Priya. This file is one transaction, so every row in it has the same
-- created_at: a chat row counts as part of whatever else happened on its task, until it is aged.

reset role;
create function inloop_test.b() returns uuid language sql immutable as $$
  select '70000000-0000-0000-0000-000000000001'::uuid $$;
-- The kinds of the current person's bell rows for a task, in order, and one of those rows.
create function inloop_test.bell(p_task uuid) returns text[] language sql stable as $$
  select coalesce(array_agg(i->>'kind' order by i->>'kind'), '{}')
  from jsonb_array_elements(public.my_notifications()->'items') i where (i->'task'->>'id')::uuid = p_task $$;
create function inloop_test.bell_row(p_task uuid, p_kind text) returns jsonb language sql stable as $$
  select i from jsonb_array_elements(public.my_notifications()->'items') i
  where (i->'task'->>'id')::uuid = p_task and i->>'kind' = p_kind limit 1 $$;

select inloop_test.ok(not has_function_privilege('anon', 'public.my_notifications()', 'execute')
  and not has_function_privilege('authenticated', 'private.status_notify()', 'execute'),
  'visitors read a bell, or people run its trigger');

select inloop_test.as_user('priya');
update public.notifications set read_at = now() where read_at is null; -- "Mark all read"
select inloop_test.ok((public.my_notifications()->>'unread')::int = 0, 'people mark their own bell read');
select inloop_test.refused($$update public.notifications set preview = 'Approved, well done' where user_id = inloop_test.uid('priya')$$,
  'people rewrite their bell rows');

select inloop_test.as_user('meera');
select public.create_task(inloop_test.b(), 'Freight quotes', '', 'medium', null, array[inloop_test.uid('priya')]);
select inloop_test.as_user('arjun'); -- not on the task, and may ask
select public.ask_for_update(inloop_test.b());
select inloop_test.as_user('priya');
select inloop_test.ok(inloop_test.bell(inloop_test.b()) = array['assigned', 'update_asked']
  and inloop_test.bell_row(inloop_test.b(), 'update_asked')->'actor'->>'full_name' = 'Arjun'
  and (select count = 1 from public.notifications where task_id = inloop_test.b() and kind = 'message'),
  'an ask for an update reaches the assignee once in the bell, while the chat row counts its line');
select inloop_test.as_user('meera');
select inloop_test.ok(not exists (select 1 from public.notifications where task_id = inloop_test.b() and kind = 'update_asked'),
  'an ask goes to the people doing the work, not to the creator');

select inloop_test.as_user('priya');
update public.tasks set status = 'done' where id = inloop_test.b(); -- goes for review
select inloop_test.as_user('meera');
select inloop_test.ok(inloop_test.bell(inloop_test.b()) = array['review']
  and inloop_test.bell_row(inloop_test.b(), 'review')->'actor'->>'full_name' = 'Priya',
  'sending a task for review tells its creator');

select public.reopen_task(inloop_test.b(), 'Add the freight quote from Vendor B.');
select inloop_test.as_user('priya');
select inloop_test.ok((select r->>'preview' = 'Add the freight quote from Vendor B.' and r->'actor'->>'full_name' = 'Meera'
  from inloop_test.bell_row(inloop_test.b(), 'reopened') r), 'reopening tells the assignees why');
select inloop_test.as_user('meera'); -- a reason is a record (Phase 1): it can't be softened or wiped afterwards
select inloop_test.refused($$select public.edit_message((select id from public.messages where task_id = inloop_test.b()
  and body like 'Add the freight%'), 'Add Vendor B''s freight quote.')$$,
  'the creator edits the reason for a reopen', 'This is the reason for sending work back or moving its due date, so it stays as written.');
select inloop_test.refused($$select public.delete_message((select id from public.messages where task_id = inloop_test.b()
  and body like 'Add the freight%'))$$,
  'the creator deletes the reason for a reopen', 'This is the reason for sending work back or moving its due date, so it stays as written.');
select inloop_test.as_user('priya');
select inloop_test.ok(inloop_test.bell_row(inloop_test.b(), 'reopened')->>'preview' = 'Add the freight quote from Vendor B.',
  'the reason stays in the bell as it was written');

select inloop_test.as_user('priya');
update public.tasks set status = 'done' where id = inloop_test.b(); -- for review again
select inloop_test.as_user('meera');
update public.tasks set status = 'done' where id = inloop_test.b(); -- approved
select inloop_test.as_user('priya');
select inloop_test.ok(inloop_test.bell(inloop_test.b()) = array['approved', 'assigned', 'reopened', 'update_asked']
  and (public.my_notifications()->>'unread')::int = 4,
  'approving tells the assignees; the bell counts the rows it shows, not the chat row behind them');

reset role; -- what happened so far, a minute ago
update public.notifications set created_at = created_at - interval '1 minute' where task_id = inloop_test.b();
select inloop_test.as_user('meera');
select public.send_message(gen_random_uuid(), inloop_test.b(), 'Thanks, all good.');
select inloop_test.as_user('priya');
-- Her chat row: Arjun's ask, Meera's reopen and reason, the approval and the thanks (not her own lines).
select inloop_test.ok((inloop_test.bell_row(inloop_test.b(), 'message')->>'count')::int = 5
  and (public.my_notifications()->>'unread')::int = 5, 'a newer message brings the chat row back, with its full count');
select public.mark_task_read(inloop_test.b());
select inloop_test.ok((public.my_notifications()->>'unread')::int = 0, 'opening the chat clears every kind of row for its task');

select inloop_test.as_user('meera');
select public.bin_task(inloop_test.b());
select inloop_test.ok(inloop_test.bell(inloop_test.b()) = '{}', 'a binned task leaves its creator''s bell');
select inloop_test.as_user('priya');
select inloop_test.ok(inloop_test.bell(inloop_test.b()) = '{}'
  and not exists (select 1 from public.notifications where task_id = inloop_test.b()),
  'and its assignees'', even straight from the table');
select inloop_test.as_user('meera');
select public.restore_task(inloop_test.b());
select inloop_test.as_user('priya');
select inloop_test.ok(inloop_test.bell(inloop_test.b()) <> '{}', 'restoring it brings its rows back');

reset role; -- a row for a task Aman can't see (Sanjay's report), as a slip elsewhere might leave
insert into public.notifications (user_id, task_id, kind, actor_id)
values (inloop_test.uid('aman'), inloop_test.b(), 'assigned', inloop_test.uid('meera'));
select inloop_test.as_user('aman');
select inloop_test.ok(inloop_test.bell(inloop_test.b()) = '{}'
  and not exists (select 1 from public.notifications where task_id = inloop_test.b()),
  'a bell row never shows a task, or its title, to someone who can''t see the task');

-- The org chart: layers, departments and the owner ------------------------------------------------
-- Nina joins Top Management, and Dev is invited (no password yet) to be placed later. The dashboard
-- puts the others on the layer for their role and makes Arjun the owner, as the migration does on a
-- live project. The layers, by position: 0 Top management, 1 Middle management, 2 Lower management.

\o /dev/null
reset role;
set local request.jwt.claims = '';
insert into inloop_test.people values ('nina', '00000000-0000-0000-0000-000000000007'), ('dev', '00000000-0000-0000-0000-000000000008');
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
values (inloop_test.uid('nina'), 'nina@inloop.test', '{"full_name": "Nina"}', now()),
  (inloop_test.uid('dev'), 'dev@inloop.test', '{"full_name": "Dev"}', null);

-- The layer at a position, as the layers are now, and a department by name.
create function inloop_test.level(p_position int) returns uuid language sql stable as $$
  select id from public.levels where position = p_position $$;
create function inloop_test.dept(p_name text) returns uuid language sql stable as $$
  select id from public.departments where lower(name) = lower(p_name) $$;
-- A person's place: their layer's position, their manager and their role ('-' for none), e.g.
-- '2 Meera employee'.
create function inloop_test.place(p_name text) returns text language sql stable as $$
  select coalesce(l.position::text, '-') || ' ' || coalesce(m.full_name, '-') || ' ' || p.role
  from public.profiles p left join public.levels l on l.id = p.level_id left join public.profiles m on m.id = p.manager_id
  where p.id = inloop_test.uid(p_name) $$;
-- One row for move_people (to the layer now at p_position), and one layer for save_levels (the layer
-- now at p_position, or a new one for null).
create function inloop_test.move(p_name text, p_position int, p_manager text default null, p_angle real default null)
returns jsonb language sql stable as $$
  select jsonb_build_object('user', inloop_test.uid(p_name), 'level', inloop_test.level(p_position),
    'manager', inloop_test.uid(p_manager), 'angle', p_angle) $$;
create function inloop_test.layer(p_position int, p_name text, p_tier text) returns jsonb language sql stable as $$
  select jsonb_build_object('id', inloop_test.level(p_position), 'name', p_name, 'tier', p_tier) $$;

update public.profiles set is_owner = false where is_owner;
update public.profiles p set level_id = inloop_test.level(case p.role when 'top_management' then 0 when 'manager' then 1 else 2 end)
where p.id in (select id from inloop_test.people where name in ('arjun', 'meera', 'sanjay', 'priya', 'aman'));
update public.profiles set level_id = inloop_test.level(0) where id = inloop_test.uid('nina');
update public.profiles set is_owner = true where id = inloop_test.uid('arjun');

select inloop_test.ok(not has_table_privilege('anon', 'public.levels', 'select')
  and not has_table_privilege('anon', 'public.departments', 'select')
  and not has_table_privilege('anon', 'public.department_members', 'select')
  and not has_function_privilege('anon', 'public.org_chart()', 'execute')
  and not has_function_privilege('anon', 'public.move_people(jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.save_levels(jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.create_department(text)', 'execute')
  and not has_function_privilege('anon', 'public.set_department_member(uuid, uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.transfer_ownership(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'private.check_place()', 'execute')
  and not has_function_privilege('authenticated', 'private.is_above(uuid, uuid)', 'execute'),
  'visitors read layers or departments or call the org chart functions, or people run its helpers');
select inloop_test.ok(has_column_privilege('authenticated', 'public.profiles', 'level_id', 'select')
  and has_column_privilege('authenticated', 'public.profiles', 'orbit_angle', 'select')
  and has_column_privilege('authenticated', 'public.profiles', 'is_owner', 'select')
  and not has_column_privilege('authenticated', 'public.profiles', 'level_id', 'update')
  and not has_column_privilege('authenticated', 'public.profiles', 'orbit_angle', 'update')
  and not has_column_privilege('authenticated', 'public.profiles', 'is_owner', 'update')
  and not has_column_privilege('authenticated', 'public.profiles', 'chat_theme', 'select'),
  'people read everyone''s layer, place and who the owner is, and change them only through the functions');
select inloop_test.ok(not has_table_privilege('authenticated', 'public.levels', 'insert, update, delete')
  and not has_table_privilege('authenticated', 'public.departments', 'insert, update, delete')
  and not has_table_privilege('authenticated', 'public.department_members', 'insert, update, delete'),
  'people write layers or departments straight to the tables');

select inloop_test.as_user('arjun');
select inloop_test.ok(inloop_test.place('nina') = '0 - top_management' and inloop_test.place('meera') = '1 Arjun manager'
  and inloop_test.place('priya') = '2 Meera employee' and inloop_test.place('dev') = '- - employee',
  'a layer gives its people their role; someone to be placed later has no layer');

-- Who may read and change the chart ---------------------------------------------------------------

select inloop_test.as_user('priya');
select inloop_test.ok((select count(*) from public.levels) = 3 and (select count(*) from public.profiles where is_owner) = 1
  and (select level_id from public.profiles where id = inloop_test.uid('meera')) = inloop_test.level(1),
  'everyone active reads the layers, who is on which, and who the owner is');
select inloop_test.refused($$select public.org_chart()$$, 'an employee reads the org chart', 'Only Top Management can see the org chart.');
select inloop_test.refused($$select public.move_people(jsonb_build_array(inloop_test.move('priya', 1, 'arjun')))$$,
  'an employee moves themselves', 'Only Top Management can move people.');
select inloop_test.refused($$select public.save_levels('[]')$$, 'an employee changes the layers',
  'Only Top Management can change the layers.');
select inloop_test.refused($$select public.create_department('Finance')$$, 'an employee adds a department',
  'Only Top Management can change departments.');
select inloop_test.refused($$select public.rename_department(gen_random_uuid(), 'Finance')$$, 'an employee renames a department',
  'Only Top Management can change departments.');
select inloop_test.refused($$select public.delete_department(gen_random_uuid())$$, 'an employee removes a department',
  'Only Top Management can change departments.');
select inloop_test.refused($$select public.set_department_member(gen_random_uuid(), inloop_test.uid('priya'), 'lead')$$,
  'an employee puts themselves in a department', 'Only Top Management can change departments.');
select inloop_test.refused($$select public.transfer_ownership(inloop_test.uid('priya'))$$, 'an employee takes ownership',
  'Only the owner can hand over ownership.');
select inloop_test.as_user('meera');
select inloop_test.refused($$select public.org_chart()$$, 'a manager reads the org chart', 'Only Top Management can see the org chart.');
select inloop_test.refused($$select public.move_people(jsonb_build_array(inloop_test.move('priya', 2, 'sanjay')))$$,
  'a manager moves their report to another team', 'Only Top Management can move people.');
select inloop_test.refused($$select public.save_levels('[]')$$, 'a manager changes the layers',
  'Only Top Management can change the layers.');
select inloop_test.refused($$select public.create_department('Finance')$$, 'a manager adds a department',
  'Only Top Management can change departments.');
select inloop_test.as_user('arjun');
select inloop_test.refused($$insert into public.levels (name, position, tier) values ('Interns', 9, 'employee')$$,
  'Top Management adds a layer straight to the table');
select inloop_test.refused($$update public.profiles set level_id = inloop_test.level(1) where id = inloop_test.uid('dev')$$,
  'Top Management places someone straight in the table');
select inloop_test.refused($$update public.profiles set is_owner = true where id = inloop_test.uid('nina')$$,
  'Top Management makes someone the owner straight in the table');

-- The owner -------------------------------------------------------------------------------------

select inloop_test.as_user('nina'); -- Top Management, not the owner
select inloop_test.refused($$select public.move_people(jsonb_build_array(inloop_test.move('meera', 0)))$$,
  'someone other than the owner moves a person into Top Management', 'Only the owner moves people into or out of Top management.');
select inloop_test.refused($$select public.move_people(jsonb_build_array(inloop_test.move('arjun', 1)))$$,
  'someone other than the owner moves the owner', 'Only the owner moves people into or out of Top management.');
select inloop_test.refused($$select public.move_people(jsonb_build_array(inloop_test.move('nina', 1, 'arjun')))$$,
  'a Top manager moves themselves out of Top Management', 'Only the owner moves people into or out of Top management.');
select inloop_test.refused($$update public.profiles set role = 'top_management' where id = inloop_test.uid('dev')$$,
  'someone other than the owner makes a person Top Management straight in the table',
  'Only the owner moves people into or out of Top management.');
select public.move_people(jsonb_build_array(inloop_test.move('arjun', 0, null, 90), inloop_test.move('nina', 0, null, 270)));
select inloop_test.ok((select orbit_angle from public.profiles where id = inloop_test.uid('arjun')) = 90
  and (select orbit_angle from public.profiles where id = inloop_test.uid('nina')) = 270,
  'any Top manager pins where faces sit, the centre''s too');
select inloop_test.refused($$select public.transfer_ownership(inloop_test.uid('nina'))$$,
  'someone other than the owner takes ownership', 'Only the owner can hand over ownership.');
select inloop_test.refused($$select public.deactivate_user(inloop_test.uid('arjun'), inloop_test.uid('nina'))$$,
  'Top Management deactivates the owner', 'The owner can''t be deactivated. Hand over ownership first.');

select inloop_test.as_user('arjun'); -- the owner
select inloop_test.refused($$select public.move_people(jsonb_build_array(inloop_test.move('arjun', 1)))$$,
  'the owner leaves the centre', 'The owner stays in the centre. Hand over ownership first.');
select inloop_test.refused($$select public.transfer_ownership(inloop_test.uid('meera'))$$,
  'the owner hands ownership to someone outside Top Management', 'Choose someone active in Top management.');
select public.move_people(jsonb_build_array(inloop_test.move('dev', 0, 'arjun', 30)));
select inloop_test.ok(inloop_test.place('dev') = '0 - top_management',
  'the owner moves someone into Top Management, where they report to no one');
select inloop_test.as_user('nina');
select inloop_test.refused($$select public.move_people(jsonb_build_array(inloop_test.move('dev', 2, 'meera')))$$,
  'a Top manager moves another out of Top Management', 'Only the owner moves people into or out of Top management.');
select inloop_test.as_user('arjun');
select public.move_people(jsonb_build_array(inloop_test.move('dev', 2, 'meera')));
select inloop_test.ok(inloop_test.place('dev') = '2 Meera employee', 'the owner moves them out again');
select public.transfer_ownership(inloop_test.uid('nina'));
select inloop_test.ok((select array_agg(full_name) from public.profiles where is_owner) = array['Nina'],
  'the owner hands ownership to another Top manager');
select inloop_test.as_user('nina');
select public.transfer_ownership(inloop_test.uid('arjun'));
select inloop_test.ok((select array_agg(full_name) from public.profiles where is_owner) = array['Arjun'], 'who hands it back');

-- Layers, and the manager-is-nearer-the-centre rule across a custom one ---------------------------------

select inloop_test.as_user('nina'); -- any Top manager arranges the layers
select public.save_levels(jsonb_build_array(inloop_test.layer(0, 'Top management', 'top_management'),
  inloop_test.layer(1, 'Middle management', 'manager'), inloop_test.layer(null, ' Team leads ', 'manager'),
  inloop_test.layer(2, 'Lower management', 'employee')));
select inloop_test.ok((select string_agg(name || ' ' || tier, ', ' order by position) from public.levels)
  = 'Top management top_management, Middle management manager, Team leads manager, Lower management employee'
  and inloop_test.place('priya') = '3 Meera employee', 'a Top manager adds a layer, and the layers outside it move out a ring');
-- Now: 0 Top management, 1 Middle management, 2 Team leads, 3 Lower management.
select inloop_test.refused($$select public.save_levels(jsonb_build_array(inloop_test.layer(0, repeat('x', 41), 'top_management'),
  inloop_test.layer(1, 'Middle management', 'manager'), inloop_test.layer(2, 'Team leads', 'manager'),
  inloop_test.layer(3, 'Lower management', 'employee')))$$, 'a layer name past 40 characters',
  'Give each layer a name of up to 40 characters.');
select inloop_test.refused($$select public.save_levels(jsonb_build_array(inloop_test.layer(0, 'Top management', 'top_management'),
  inloop_test.layer(1, 'Middle management', 'boss'), inloop_test.layer(2, 'Team leads', 'manager'),
  inloop_test.layer(3, 'Lower management', 'employee')))$$, 'a layer that does something unknown',
  'Choose what each layer''s people can do.');
select inloop_test.refused($$select public.save_levels(jsonb_build_array(inloop_test.layer(0, 'Top management', 'top_management'),
  inloop_test.layer(1, 'Middle management', 'top_management'), inloop_test.layer(2, 'Team leads', 'manager'),
  inloop_test.layer(3, 'Lower management', 'employee')))$$, 'a second Top Management layer',
  'Only the centre layer is Top management.');
select inloop_test.refused($$select public.save_levels(jsonb_build_array(inloop_test.layer(0, 'Top management', 'top_management'),
  inloop_test.layer(1, 'Middle management', 'manager'), inloop_test.layer(2, 'Team leads', 'employee'),
  inloop_test.layer(3, 'Lower management', 'manager')))$$, 'a layer that does more than one inside it',
  'A layer can''t do more than the layers inside it.');
select inloop_test.refused($$select public.save_levels(jsonb_build_array(inloop_test.layer(1, 'Middle management', 'top_management'),
  inloop_test.layer(0, 'Top management', 'manager'), inloop_test.layer(2, 'Team leads', 'manager'),
  inloop_test.layer(3, 'Lower management', 'employee')))$$, 'another layer in the centre', 'The centre layer stays first.');
select inloop_test.refused($$select public.save_levels(jsonb_build_array(inloop_test.layer(0, 'Top management', 'top_management'),
  inloop_test.layer(1, 'Middle management', 'manager'), inloop_test.layer(2, 'Team leads', 'manager')))$$,
  'removing a layer people are on', 'Move everyone off a layer before removing it.');
select inloop_test.refused($$select public.save_levels(jsonb_build_array(inloop_test.layer(0, 'Top management', 'top_management'),
  inloop_test.layer(1, 'Middle management', 'manager'), inloop_test.layer(2, 'Team leads', 'manager'),
  inloop_test.layer(3, 'Lower management', 'employee'),
  jsonb_build_object('id', gen_random_uuid(), 'name', 'Interns', 'tier', 'employee')))$$,
  'a layer someone else removed', 'That layer no longer exists. Reload and try again.');

select public.move_people(jsonb_build_array(inloop_test.move('priya', 2, 'meera', 45)));
select public.move_people(jsonb_build_array(inloop_test.move('aman', 3, 'priya')));
select inloop_test.ok(inloop_test.place('priya') = '2 Meera manager' and inloop_test.place('aman') = '3 Priya employee',
  'across a custom layer: a team lead reports to Middle management and gets a manager''s rights, and Lower management reports to them');
select inloop_test.refused($$select public.move_people(jsonb_build_array(inloop_test.move('dev', 2, 'priya')))$$,
  'someone reports to a person on their own layer',
  'That change would leave someone reporting to a person who isn''t nearer the centre.');
select inloop_test.refused($$select public.move_people(jsonb_build_array(inloop_test.move('sanjay', 1, 'priya')))$$,
  'someone reports to a person further out',
  'That change would leave someone reporting to a person who isn''t nearer the centre.');
select inloop_test.refused($$select public.move_people(jsonb_build_array(inloop_test.move('priya', 3, 'meera')))$$,
  'someone moves out level with a person who reports to them',
  'That change would leave someone reporting to a person who isn''t nearer the centre.');
select inloop_test.refused($$update public.profiles set manager_id = inloop_test.uid('priya') where id = inloop_test.uid('sanjay')$$,
  'someone reports to a person further out, straight in the table', 'Choose a manager who ranks above this person.');
select inloop_test.refused($$select public.save_levels(jsonb_build_array(inloop_test.layer(0, 'Top management', 'top_management'),
  inloop_test.layer(2, 'Team leads', 'manager'), inloop_test.layer(1, 'Middle management', 'manager'),
  inloop_test.layer(3, 'Lower management', 'employee')))$$, 'an order that puts a team lead inside their manager',
  'That change would leave someone reporting to a person who isn''t nearer the centre.');
select inloop_test.ok((select string_agg(name, ', ' order by position) from public.levels)
  = 'Top management, Middle management, Team leads, Lower management', 'a refused order changes nothing');

-- A demotion with its knock-on move, in the order that fails row by row: Meera goes out to Team
-- leads under Sanjay before Priya, a team lead who reports to her, follows her there. Dev (Lower
-- management) stays with Meera. Then its undo, again in the order that fails row by row.
select public.move_people(jsonb_build_array(inloop_test.move('meera', 2, 'sanjay', 10), inloop_test.move('priya', 2, 'sanjay', 20)));
select inloop_test.ok(inloop_test.place('meera') = '2 Sanjay manager' and inloop_test.place('priya') = '2 Sanjay manager'
  and inloop_test.place('dev') = '3 Meera employee', 'a demotion and its knock-on move land together, in any order');
select public.move_people(jsonb_build_array(inloop_test.move('priya', 2, 'meera', 45), inloop_test.move('meera', 1, 'arjun')));
select inloop_test.ok(inloop_test.place('meera') = '1 Arjun manager' and inloop_test.place('priya') = '2 Meera manager'
  and (select orbit_angle from public.profiles where id = inloop_test.uid('priya')) = 45
  and (select orbit_angle from public.profiles where id = inloop_test.uid('meera')) is null, 'and so does its undo');

select inloop_test.refused($$select public.move_people(jsonb_build_array(inloop_test.move('dev', 3, 'priya', 30),
  inloop_test.move('sanjay', 1, 'priya')))$$, 'a batch with one row that breaks the chain',
  'That change would leave someone reporting to a person who isn''t nearer the centre.');
select inloop_test.refused($$select public.move_people(jsonb_build_array(inloop_test.move('dev', 3, 'priya', 30),
  inloop_test.move('arjun', 1)))$$, 'a batch with one row that isn''t allowed',
  'Only the owner moves people into or out of Top management.');
select inloop_test.ok(inloop_test.place('dev') = '3 Meera employee'
  and (select orbit_angle from public.profiles where id = inloop_test.uid('dev')) is null, 'a refused batch moves nobody');
select inloop_test.refused($$select public.move_people(jsonb_build_array(inloop_test.move('dev', 3, 'priya'),
  inloop_test.move('dev', 3, 'meera')))$$, 'a batch that moves someone twice', 'Move each person once.');
select inloop_test.refused($$select public.move_people(jsonb_build_array(inloop_test.move('ravi', 3, 'priya')))$$,
  'moving someone deactivated', 'Choose active people.');
select inloop_test.refused($$select public.move_people(jsonb_build_array(inloop_test.move('dev', 3, 'ravi')))$$,
  'reporting to someone deactivated', 'Choose active people.');
select inloop_test.refused($$select public.move_people(jsonb_build_array(jsonb_build_object('user', inloop_test.uid('dev'),
  'level', gen_random_uuid())))$$, 'a layer that no longer exists', 'That layer no longer exists. Reload and try again.');
select inloop_test.refused($$select public.move_people(jsonb_build_array(inloop_test.move('dev', 3, 'priya', 360)))$$,
  'a place off the ring', 'Choose a place on the ring.');
select inloop_test.refused($$select public.move_people('{}')$$, 'moves that aren''t a list', 'Choose who to move.');

select public.move_people(jsonb_build_array(inloop_test.move('dev', null, 'meera', 30)));
select inloop_test.ok(inloop_test.place('dev') = '- - employee'
  and (select orbit_angle from public.profiles where id = inloop_test.uid('dev')) is null,
  'back to the tray: no layer, no manager, no place on a ring');

select public.move_people(jsonb_build_array(inloop_test.move('priya', 3, 'meera'), inloop_test.move('aman', 3, 'sanjay')));
select public.save_levels(jsonb_build_array(inloop_test.layer(0, 'Top management', 'top_management'),
  inloop_test.layer(1, 'Middle management', 'employee'), inloop_test.layer(3, 'Staff', 'employee')));
select inloop_test.ok((select string_agg(name || ' ' || tier, ', ' order by position) from public.levels)
  = 'Top management top_management, Middle management employee, Staff employee'
  and inloop_test.place('meera') = '1 Arjun employee' and inloop_test.place('priya') = '2 Meera employee',
  'an empty layer goes, a layer is renamed, and a layer''s new tier changes what its people may do');
select public.save_levels(jsonb_build_array(inloop_test.layer(0, 'Top management', 'top_management'),
  inloop_test.layer(1, 'Middle management', 'manager'), inloop_test.layer(2, 'Lower management', 'employee')));
select inloop_test.ok(inloop_test.place('meera') = '1 Arjun manager' and inloop_test.place('sanjay') = '1 Arjun manager'
  and inloop_test.place('aman') = '2 Sanjay employee', 'and back');

-- Departments -----------------------------------------------------------------------------------

select inloop_test.as_user('arjun');
select public.create_department('  Finance ');
select public.create_department('Ops');
select inloop_test.refused($$select public.create_department('finance')$$, 'two departments with one name',
  'There''s already a department with that name.');
select inloop_test.refused($$select public.create_department(repeat('x', 41))$$, 'a department name past 40 characters',
  'Give the department a name of up to 40 characters.');
select public.rename_department(inloop_test.dept('Ops'), 'Operations');
select inloop_test.refused($$select public.rename_department(inloop_test.dept('Operations'), 'FINANCE')$$,
  'renaming a department to another''s name', 'There''s already a department with that name.');
select inloop_test.refused($$select public.rename_department(gen_random_uuid(), 'Legal')$$, 'renaming a department that''s gone',
  'That department no longer exists.');
select inloop_test.ok((select string_agg(name, ', ' order by name) from public.departments) = 'Finance, Operations',
  'Top Management names and renames departments');

select public.set_department_member(inloop_test.dept('Finance'), inloop_test.uid('priya'), 'lead');
select public.set_department_member(inloop_test.dept('Finance'), inloop_test.uid('aman'), 'member');
select public.set_department_member(inloop_test.dept('Finance'), inloop_test.uid('aman'), 'lead');
select public.set_department_member(inloop_test.dept('Operations'), inloop_test.uid('aman'), 'member');
select public.set_department_member(inloop_test.dept('Operations'), inloop_test.uid('dev'), 'lead');
select inloop_test.ok((select string_agg(p.full_name || case when m.is_lead then ' (lead)' else '' end, ', ' order by p.full_name)
  from public.department_members m join public.profiles p on p.id = m.user_id where m.department_id = inloop_test.dept('Finance'))
  = 'Aman (lead), Priya', 'a new lead replaces the old one, who stays a member');
reset role; -- the table itself allows one lead
do $$
begin
  update public.department_members set is_lead = true where user_id = inloop_test.uid('priya');
  raise exception 'FAIL: a department with two leads (it was allowed)';
exception when unique_violation then
end $$;
select inloop_test.as_user('arjun');
select public.set_department_member(inloop_test.dept('Finance'), inloop_test.uid('priya'), 'out');
select public.set_department_member(inloop_test.dept('Finance'), inloop_test.uid('priya'), 'out'); -- again changes nothing
select inloop_test.ok(not exists (select 1 from public.department_members
  where department_id = inloop_test.dept('Finance') and user_id = inloop_test.uid('priya')), 'someone leaves a department');
select inloop_test.refused($$select public.set_department_member(inloop_test.dept('Finance'), inloop_test.uid('priya'), 'boss')$$,
  'a department state that doesn''t exist', 'Choose out, member or lead.');
select inloop_test.refused($$select public.set_department_member(inloop_test.dept('Finance'), inloop_test.uid('ravi'), 'member')$$,
  'someone deactivated joins a department', 'Choose an active person.');
select inloop_test.refused($$select public.set_department_member(gen_random_uuid(), inloop_test.uid('priya'), 'member')$$,
  'joining a department that''s gone', 'That department no longer exists.');
select inloop_test.refused($$insert into public.departments (name) values ('Legal')$$,
  'Top Management adds a department straight to the table');
select inloop_test.refused($$insert into public.department_members (department_id, user_id)
  values (inloop_test.dept('Finance'), inloop_test.uid('priya'))$$, 'Top Management adds a member straight to the table');

select inloop_test.as_user('priya');
select inloop_test.ok((select count(*) from public.departments) = 2 and (select count(*) from public.department_members) = 3,
  'everyone active reads the departments and who is in them');
select inloop_test.as_user('ravi'); -- deactivated
select inloop_test.ok(not exists (select 1 from public.levels) and not exists (select 1 from public.departments)
  and not exists (select 1 from public.department_members), 'a deactivated person reads no layers or departments');

-- The chart as the app reads it -------------------------------------------------------------------

select inloop_test.as_user('nina');
-- Counts are checked against the profiles themselves, so this also holds on a database with real people.
select inloop_test.ok((select string_agg(concat_ws(' ', l->>'name', l->>'position', l->>'tier'), ', '
  order by (l->>'position')::int) from jsonb_array_elements(public.org_chart()->'levels') l)
  = 'Top management 0 top_management, Middle management 1 manager, Lower management 2 employee'
  and (select bool_and((l->>'count')::int = (select count(*) from public.profiles p
    where p.level_id = (l->>'id')::uuid and p.deactivated_at is null)) from jsonb_array_elements(public.org_chart()->'levels') l),
  'the org chart''s layers, centre first, with how many active people each has');
select inloop_test.ok((select array_agg(k order by k) from jsonb_object_keys(public.org_chart()->'people'->0) k)
  = array['avatar_path', 'departments', 'full_name', 'id', 'is_owner', 'level_id', 'manager_id', 'orbit_angle', 'role', 'status'],
  'each person on the org chart has the fields the app reads');
select inloop_test.ok((select p->'departments' = jsonb_build_array(
    jsonb_build_object('id', inloop_test.dept('Finance'), 'is_lead', true),
    jsonb_build_object('id', inloop_test.dept('Operations'), 'is_lead', false))
    or p->'departments' = jsonb_build_array(
    jsonb_build_object('id', inloop_test.dept('Operations'), 'is_lead', false),
    jsonb_build_object('id', inloop_test.dept('Finance'), 'is_lead', true))
  from jsonb_array_elements(public.org_chart()->'people') p where p->>'id' = inloop_test.uid('aman')::text)
  and (select p->>'status' = 'invited' and p->'level_id' = 'null' and p->'manager_id' = 'null'
    and p->'departments' = jsonb_build_array(jsonb_build_object('id', inloop_test.dept('Operations'), 'is_lead', true))
    from jsonb_array_elements(public.org_chart()->'people') p where p->>'id' = inloop_test.uid('dev')::text)
  and (select p->>'is_owner' = 'true' and p->>'status' = 'active' and p->'orbit_angle' = '90' and p->>'level_id' = inloop_test.level(0)::text
    from jsonb_array_elements(public.org_chart()->'people') p where p->>'id' = inloop_test.uid('arjun')::text)
  and (select p->>'manager_id' = inloop_test.uid('meera')::text and p->>'role' = 'employee'
    from jsonb_array_elements(public.org_chart()->'people') p where p->>'id' = inloop_test.uid('priya')::text)
  and not exists (select 1 from jsonb_array_elements(public.org_chart()->'people') p where p->>'id' = inloop_test.uid('ravi')::text)
  and (select string_agg(d->>'name', ', ') from jsonb_array_elements(public.org_chart()->'departments') d) = 'Finance, Operations',
  'the org chart lists active people with their place, ownership, status and departments, and the departments');

select public.deactivate_user(inloop_test.uid('dev'), inloop_test.uid('priya'));
select inloop_test.ok(exists (select 1 from public.department_members where user_id = inloop_test.uid('dev'))
  and not exists (select 1 from jsonb_array_elements(public.org_chart()->'people') p where p->>'id' = inloop_test.uid('dev')::text),
  'deactivating someone keeps their departments, and takes them off the org chart');
select public.delete_department(inloop_test.dept('Operations'));
select public.delete_department(gen_random_uuid()); -- one that's gone changes nothing
select inloop_test.ok(inloop_test.dept('Operations') is null
  and not exists (select 1 from public.department_members where user_id = inloop_test.uid('dev')),
  'removing a department takes its people with it');

reset role;
\o

-- Time budgets -----------------------------------------------------------------------------------
-- Task T: Meera's, for Priya (her report) and herself. Only task T's rows are counted, and the team
-- overview is compared with how it stood before, so this also holds on a database with real people.

\o /dev/null
reset role;
create function inloop_test.t() returns uuid language sql immutable as $$
  select '80000000-0000-0000-0000-000000000001'::uuid $$;
-- An assignee of task T as the current person's task list shows them.
create function inloop_test.on_t(p_name text) returns jsonb language sql stable as $$
  select a from public.task_list() l, jsonb_array_elements(l.assignees) a
  where l.id = inloop_test.t() and a->>'id' = inloop_test.uid(p_name)::text $$;
-- Everyone's over_time rows for task T, e.g. 'Priya to Meera: 6h 1m of 4h planned'.
create function inloop_test.over_rows() returns text language sql stable as $$
  select coalesce(string_agg(a.full_name || ' to ' || u.full_name || ': ' || n.preview, ', ' order by n.preview), '')
  from public.notifications n join public.profiles a on a.id = n.actor_id join public.profiles u on u.id = n.user_id
  where n.task_id = inloop_test.t() and n.kind = 'over_time' $$;
create function inloop_test.told(p_name text) returns boolean language sql stable as $$
  select over_notified_at is not null from public.task_assignees where task_id = inloop_test.t() and user_id = inloop_test.uid(p_name) $$;

select inloop_test.ok(not has_function_privilege('anon', 'public.set_planned_time(uuid, uuid, int)', 'execute')
  and not has_function_privilege('authenticated', 'private.time_over_plan()', 'execute')
  and not has_function_privilege('authenticated', 'private.hours_text(int)', 'execute')
  and has_column_privilege('authenticated', 'public.task_assignees', 'planned_min', 'select')
  and not has_column_privilege('authenticated', 'public.task_assignees', 'planned_min', 'update')
  and not has_column_privilege('authenticated', 'public.task_assignees', 'over_notified_at', 'update')
  and not has_column_privilege('authenticated', 'public.task_assignees', 'planned_min', 'insert')
  and not has_column_privilege('authenticated', 'public.task_assignees', 'over_notified_at', 'insert'),
  'visitors plan time, or people write plans or their announcements other than through set_planned_time');

select inloop_test.as_user('meera');
select public.create_task(inloop_test.t(), 'Freight plan', '', 'medium', null, array[inloop_test.uid('priya'), inloop_test.uid('meera')]);
select planned_open_min as planned0, spent_open_min as spent0 from public.team_overview() where id = inloop_test.uid('priya') \gset

-- Who may plan time
select inloop_test.as_user('priya'); -- on the task, but didn't give it
select inloop_test.refused($$select public.set_planned_time(inloop_test.t(), inloop_test.uid('priya'), 240)$$,
  'an assignee plans their own time', 'Only the person who gave this task can plan its time.');
select inloop_test.refused($$update public.task_assignees set planned_min = 999
  where task_id = inloop_test.t() and user_id = inloop_test.uid('priya')$$, 'an assignee plans their time straight in the table');
select inloop_test.refused($$update public.task_assignees set over_notified_at = now()
  where task_id = inloop_test.t() and user_id = inloop_test.uid('priya')$$, 'an assignee silences going over straight in the table');
select inloop_test.as_user('arjun'); -- Top Management sees the task, but didn't give it
select inloop_test.refused($$select public.set_planned_time(inloop_test.t(), inloop_test.uid('priya'), 240)$$,
  'Top Management plans time on a task someone else gave', 'Only the person who gave this task can plan its time.');
reset role; -- a task Ravi gave before he left
insert into public.tasks (id, title, created_by) values ('80000000-0000-0000-0000-000000000002', 'Old claim', inloop_test.uid('ravi'));
insert into public.task_assignees (task_id, user_id) values ('80000000-0000-0000-0000-000000000002', inloop_test.uid('priya'));
select inloop_test.as_user('ravi'); -- deactivated
select inloop_test.refused($$select public.set_planned_time('80000000-0000-0000-0000-000000000002', inloop_test.uid('priya'), 60)$$,
  'someone deactivated plans time on a task they gave', 'Only the person who gave this task can plan its time.');

-- The bounds
select inloop_test.as_user('meera');
select inloop_test.refused($$select public.set_planned_time(inloop_test.t(), inloop_test.uid('priya'), 0)$$,
  'a plan of no time', 'Choose between 1 minute and 100,000 minutes.');
select inloop_test.refused($$select public.set_planned_time(inloop_test.t(), inloop_test.uid('priya'), 100001)$$,
  'a plan past 100,000 minutes', 'Choose between 1 minute and 100,000 minutes.');
select inloop_test.refused($$select public.set_planned_time(inloop_test.t(), inloop_test.uid('aman'), 60)$$,
  'a plan for someone not on the task', 'Choose someone on this task.');
select public.set_planned_time(inloop_test.t(), inloop_test.uid('priya'), 100000);
select inloop_test.ok((inloop_test.on_t('priya')->>'planned_min')::int = 100000, 'the creator plans up to 100,000 minutes');
select public.set_planned_time(inloop_test.t(), inloop_test.uid('priya'), 1);
select inloop_test.ok((inloop_test.on_t('priya')->>'planned_min')::int = 1, 'and as little as a minute');
select public.set_planned_time(inloop_test.t(), inloop_test.uid('priya'), null);
select inloop_test.ok(inloop_test.on_t('priya')->'planned_min' = 'null', 'and clears a plan');
select public.set_planned_time(inloop_test.t(), inloop_test.uid('priya'), 240); -- 4h
select public.set_planned_time(inloop_test.t(), inloop_test.uid('meera'), 30); -- her own half hour

-- Going over: announced once, and again after dropping back
select inloop_test.as_user('priya');
select public.save_time(inloop_test.entry(20), inloop_test.t(), inloop_test.today(), 200);
reset role;
select inloop_test.ok(inloop_test.over_rows() = '' and not inloop_test.told('priya'), 'time within the plan announces nothing');
select inloop_test.as_user('priya');
select public.save_time(inloop_test.entry(21), inloop_test.t(), inloop_test.today(), 161); -- 6h 1m in all
select public.save_time(inloop_test.entry(22), inloop_test.t(), inloop_test.today(), 30);
select public.start_timer(inloop_test.t());
select public.stop_timer(inloop_test.t()); -- a minute more: 6h 32m
reset role;
select inloop_test.ok(inloop_test.over_rows() = 'Priya to Meera: 6h 1m of 4h planned' and inloop_test.told('priya'),
  'going over the plan tells the creator once, with how far it went');
-- Meera's other rows, a minute ago, so the latest 30 in her bell surely hold this one.
update public.notifications set created_at = created_at - interval '1 minute'
where user_id = inloop_test.uid('meera') and task_id <> inloop_test.t();
select inloop_test.as_user('meera');
select inloop_test.ok((select r->'actor'->>'full_name' = 'Priya' and r->>'preview' = '6h 1m of 4h planned' and r->'task'->>'title' = 'Freight plan'
  from inloop_test.bell_row(inloop_test.t(), 'over_time') r), 'the creator''s bell says who went over, on which task, by how much');

select inloop_test.as_user('priya');
select public.save_time(inloop_test.entry(21), inloop_test.t(), inloop_test.today(), 9); -- corrected: exactly 4h in all
reset role;
select inloop_test.ok(not inloop_test.told('priya'), 'dropping back to the plan forgets the going over');
select inloop_test.as_user('priya');
select public.save_time(inloop_test.entry(23), inloop_test.t(), inloop_test.today(), 10); -- 4h 10m
reset role;
select inloop_test.ok(inloop_test.over_rows() = 'Priya to Meera: 4h 10m of 4h planned, Priya to Meera: 6h 1m of 4h planned',
  'going over again tells the creator again');

select inloop_test.as_user('meera');
select public.set_planned_time(inloop_test.t(), inloop_test.uid('priya'), 240); -- the same plan again (a retry)
select inloop_test.ok(inloop_test.told('priya'), 'saving the same plan again changes nothing');
select public.set_planned_time(inloop_test.t(), inloop_test.uid('priya'), 300); -- 5h
select inloop_test.ok(not inloop_test.told('priya'), 'a new plan forgets the going over');

select public.save_time(inloop_test.entry(24), inloop_test.t(), inloop_test.today(), 45); -- over her own half hour
reset role;
select inloop_test.ok(inloop_test.told('meera') and inloop_test.over_rows() not like '%Meera to%',
  'going over on a task you gave yourself tells no one');

-- The task list and the team overview
select inloop_test.as_user('meera');
select inloop_test.ok((select array_agg(k order by k) from jsonb_object_keys(inloop_test.on_t('priya')) k)
  = array['acknowledged_at', 'avatar_path', 'away_until', 'full_name', 'id', 'planned_min', 'spent_min'] -- away_until: 20261027120000_leave_owner.sql
  and (inloop_test.on_t('priya')->>'planned_min')::int = 300 and (inloop_test.on_t('priya')->>'spent_min')::int = 250
  and (inloop_test.on_t('meera')->>'planned_min')::int = 30 and (inloop_test.on_t('meera')->>'spent_min')::int = 45,
  'the list gives each assignee their plan and their finished time, besides what it gave before');
select inloop_test.as_user('priya');
select public.start_timer(inloop_test.t());
select inloop_test.ok((inloop_test.on_t('priya')->>'spent_min')::int = 250, 'a running timer isn''t finished time yet');
select public.save_time(gen_random_uuid(), '80000000-0000-0000-0000-000000000002', inloop_test.today(), 15); -- Ravi's old claim: open, no plan
update public.tasks set status = 'done' where id = inloop_test.t(); -- for review, which stops her timer: a minute more
select inloop_test.as_user('meera');
select inloop_test.ok((select (planned_open_min - :planned0, spent_open_min - :spent0) = (300, 251)
  from public.team_overview() where id = inloop_test.uid('priya')),
  'the overview adds up someone''s plans and their finished time on those planned open tasks, in review too, not on unplanned ones');
update public.tasks set status = 'done' where id = inloop_test.t(); -- approved
select inloop_test.ok((select (planned_open_min, spent_open_min) = (:planned0, :spent0)
  from public.team_overview() where id = inloop_test.uid('priya')), 'and leaves out finished tasks');
select public.bin_task(inloop_test.t());
select inloop_test.refused($$select public.set_planned_time(inloop_test.t(), inloop_test.uid('priya'), 60)$$,
  'planning time on a binned task', 'This task is in the bin, so its time can’t be planned.');

-- Notifications on devices (web push) --------------------------------------------------------------

reset role;
select inloop_test.ok(not has_table_privilege('authenticated', 'public.push_subscriptions', 'select')
  and not has_table_privilege('authenticated', 'private.push_settings', 'select')
  and not has_function_privilege('authenticated', 'public.push_target(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.save_push(text, text, text)', 'execute')
  and has_function_privilege('authenticated', 'public.save_push(text, text, text)', 'execute'),
  'people can read devices, the app''s secret or what gets sent');
-- A test device's address, who it belongs to, and one of Priya's bell rows on task P as the app's
-- server would send it.
create function inloop_test.device(p_n int) returns text language sql immutable as $$
  select 'https://fcm.googleapis.com/fcm/send/qa-device-' || p_n $$;
create function inloop_test.owner_of(p_n int) returns text language sql stable as $$
  select p.name from public.push_subscriptions d join inloop_test.people p on p.id = d.user_id
  where d.endpoint = inloop_test.device(p_n) $$;
create function inloop_test.p() returns uuid language sql immutable as $$
  select '90000000-0000-0000-0000-000000000001'::uuid $$;
create function inloop_test.push(p_who text, p_kind text) returns jsonb language sql stable as $$
  select public.push_target(n.id) from public.notifications n
  where n.user_id = inloop_test.uid(p_who) and n.task_id = inloop_test.p() and n.kind = p_kind $$;
grant usage on schema inloop_test to service_role; -- these checks act as the app's server too
grant select on inloop_test.people to service_role;

select inloop_test.as_user('aman');
select public.save_push(inloop_test.device(1), repeat('B', 87), repeat('a', 22));
select inloop_test.refused($$select public.save_push('https://example.com/push/1', repeat('B', 87), repeat('a', 22))$$,
  'saving a device that isn''t a browser''s push service', 'This browser can’t get notifications from Inlooop.');
select inloop_test.as_user('priya'); -- Priya signs in on Aman's laptop and turns them on
select public.save_push(inloop_test.device(1), repeat('C', 87), repeat('b', 22));
select inloop_test.as_user('aman');
select public.remove_push(inloop_test.device(1));
reset role;
select inloop_test.ok(inloop_test.owner_of(1) = 'priya',
  'a device belongs to whoever turned notifications on there last, and only they can remove it');

select inloop_test.as_user('aman');
select public.save_push(inloop_test.device(n), repeat('B', 87), repeat('a', 22)) from generate_series(2, 12) n;
reset role;
select inloop_test.ok((select count(*) from public.push_subscriptions where user_id = inloop_test.uid('aman')) = 10
  and inloop_test.owner_of(2) is null and inloop_test.owner_of(12) = 'aman', 'someone keeps their 10 latest devices');

select inloop_test.as_user('arjun');
select public.create_task(inloop_test.p(), 'Dock schedule', '', 'medium', null, array[inloop_test.uid('aman'), inloop_test.uid('priya')]);
select inloop_test.as_user('aman');
select public.send_message(gen_random_uuid(), inloop_test.p(), '@Priya the dock is booked', p_mentions => array[inloop_test.uid('priya')]);
set role service_role;
select inloop_test.ok((select r->>'text' = '@Priya the dock is booked' and r->>'actor' = 'Aman' and r->>'kind' = 'mention'
    and r->'task'->>'title' = 'Dock schedule' and r ? 'actor_photo' and (r->>'said')::boolean and r->'devices' = jsonb_build_array(jsonb_build_object(
      'endpoint', inloop_test.device(1), 'p256dh', repeat('C', 87), 'auth', repeat('b', 22)))
  from inloop_test.push('priya', 'mention') r), 'a mention goes out with the message, who sent it, the task and Priya''s device');
select inloop_test.ok(inloop_test.push('priya', 'message') is null, 'the same message''s chat row stands back, so it pops up once');
select inloop_test.ok(inloop_test.push('arjun', 'message') is null, 'someone without a device gets nothing sent');
reset role;
update public.notifications set created_at = created_at - interval '1 minute'
where user_id = inloop_test.uid('priya') and task_id = inloop_test.p() and kind <> 'message';
select inloop_test.as_user('aman');
select public.send_message(gen_random_uuid(), inloop_test.p(), 'Gate 4 from 10');
set role service_role;
select inloop_test.ok((select r->>'text' = 'Gate 4 from 10' and (r->>'count')::int = 2 from inloop_test.push('priya', 'message') r),
  'the next message goes out on the chat row, counting up');
reset role;
update public.notifications set read_at = now() where user_id = inloop_test.uid('priya') and task_id = inloop_test.p();
set role service_role;
select inloop_test.ok(inloop_test.push('priya', 'message') is null and inloop_test.push('priya', 'mention') is null,
  'nothing goes out for rows already read');

-- Managers see the work of everyone below them --------------------------------------------------------

reset role;
set local request.jwt.claims = '';
insert into inloop_test.people values ('neel', '00000000-0000-0000-0000-000000000009'), ('tara', '00000000-0000-0000-0000-000000000010');
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
values (inloop_test.uid('neel'), 'neel@inloop.test', '{"full_name": "Neel"}', now()),
  (inloop_test.uid('tara'), 'tara@inloop.test', '{"full_name": "Tara"}', now());
-- Tasks made by these checks, by number.
create function inloop_test.deep(p_n int) returns uuid language sql immutable as $$
  select ('a0000000-0000-0000-0000-00000000000' || p_n)::uuid $$;
-- A Team leads layer between Middle and Lower: Neel there under Meera, Tara in Lower under Neel.
select inloop_test.as_user('arjun');
select public.save_levels(jsonb_build_array(inloop_test.layer(0, 'Top management', 'top_management'),
  inloop_test.layer(1, 'Middle management', 'manager'), inloop_test.layer(null, 'Team leads', 'manager'),
  inloop_test.layer(2, 'Lower management', 'employee')));
select public.move_people(jsonb_build_array(inloop_test.move('neel', 2, 'meera'), inloop_test.move('tara', 3, 'neel')));
-- Two tasks for Tara, who reports to Neel, who reports to Meera: Neel's, and a private one of Arjun's.
select inloop_test.as_user('neel');
select public.create_task(inloop_test.deep(1), 'Dock rota', '', 'low', null, array[inloop_test.uid('tara')]);
select inloop_test.as_user('arjun');
select public.create_task(inloop_test.deep(2), 'Tara''s pay', '', 'low', null, array[inloop_test.uid('tara')], p_private => true);

select inloop_test.as_user('meera');
select inloop_test.ok(exists (select 1 from public.tasks where id = inloop_test.deep(1)),
  'a manager sees the work of the people their reports manage');
select inloop_test.ok(not exists (select 1 from public.tasks where id = inloop_test.deep(2)),
  'but still not a private task of top management''s');
select inloop_test.ok(inloop_test.uid('neel') = any (public.my_team()) and inloop_test.uid('tara') = any (public.my_team())
  and not inloop_test.uid('aman') = any (public.my_team()), 'My team is everyone below you, and no other team');
select inloop_test.ok(exists (select 1 from public.team_overview() where id = inloop_test.uid('tara')),
  'the team overview shows everyone below you too');
select inloop_test.as_user('sanjay');
select inloop_test.ok(not exists (select 1 from public.tasks where id = inloop_test.deep(1)), 'another team''s manager doesn''t see it');
select inloop_test.as_user('tara');
select inloop_test.ok(public.my_team() = '{}', 'someone with nobody below them has no team');

reset role;
\o

-- Task history, Extend, deadline alerts and integrity fixes (Phase 1) --------------------------------
-- Tasks H1–H12. H1, Meera's for Priya, goes through every change of status; H2, Meera's for Priya,
-- Neel and herself, through every change of due date and Extend; H3, Neel's for Tara, goes in the bin;
-- H4–H12 wait for the daily reminders. Only these tasks are counted, so this also holds on a database
-- with real people.

\o /dev/null
reset role;
create function inloop_test.h(p_n int) returns uuid language sql immutable as $$
  select ('b0000000-0000-0000-0000-' || lpad(p_n::text, 12, '0'))::uuid $$;
-- A task's history, oldest first: what happened and who did it ('-': nobody signed in), e.g.
-- 'started Priya, submitted Priya'. Read straight from the table: nobody else can.
create function inloop_test.history(p_task uuid) returns text language sql stable as $$
  select coalesce(string_agg(e.kind || ' ' || coalesce(p.full_name, '-'), ', ' order by e.id), '')
  from private.task_events e left join public.profiles p on p.id = e.actor_id
  where e.task_id = p_task $$;
-- A task's due-date changes, oldest first, in days from today ('none': no date), e.g. 'Meera 5 to 4'.
create function inloop_test.moves(p_task uuid) returns text language sql stable as $$
  select coalesce(string_agg(coalesce(p.full_name, '-') || ' ' || coalesce((e.old_due - inloop_test.today())::text, 'none')
    || ' to ' || coalesce((e.new_due - inloop_test.today())::text, 'none'), ', ' order by e.id), '')
  from private.task_events e left join public.profiles p on p.id = e.actor_id
  where e.task_id = p_task and e.kind = 'due' $$;
-- The reasons a task's history keeps, oldest first.
create function inloop_test.reasons(p_task uuid) returns text[] language sql stable as $$
  select coalesce(array_agg(m.body order by e.id), '{}')
  from private.task_events e join public.messages m on m.id = e.reason_id
  where e.task_id = p_task $$;
-- The reminders a task got, e.g. 'due_in_2_days meera, due_soon priya'.
create function inloop_test.reminders(p_task uuid) returns text language sql stable as $$
  select coalesce(string_agg(n.kind || ' ' || t.name, ', ' order by n.kind, t.name), '')
  from public.notifications n join inloop_test.people t on t.id = n.user_id
  where n.task_id = p_task and n.kind in ('due_in_2_days', 'due_soon', 'overdue') $$;

select inloop_test.ok(not has_table_privilege('anon', 'private.task_events', 'select, insert, update, delete')
  and not has_table_privilege('authenticated', 'private.task_events', 'select, insert, update, delete')
  and not has_function_privilege('anon', 'private.task_history()', 'execute')
  and not has_function_privilege('authenticated', 'private.task_history()', 'execute')
  and not has_function_privilege('anon', 'private.send_due_reminders()', 'execute')
  and not has_function_privilege('authenticated', 'private.send_due_reminders()', 'execute')
  and not has_function_privilege('anon', 'public.extend_due_date(uuid, date, text)', 'execute')
  and has_function_privilege('authenticated', 'public.extend_due_date(uuid, date, text)', 'execute'),
  'visitors or people read the history or run its trigger or the reminder job, or people can''t extend a due date');
select inloop_test.as_user('meera');
select inloop_test.refused($$select * from private.task_events$$, 'someone reads the history straight from the table');

-- Got it: the server's time, once (B-02)
select public.create_task(inloop_test.h(1), 'Audit trail', '', 'medium', inloop_test.today() + 3, array[inloop_test.uid('priya')]);
select inloop_test.as_user('priya');
update public.task_assignees set acknowledged_at = now() - interval '3 days' where task_id = inloop_test.h(1); -- a forged time
select inloop_test.ok((select acknowledged_at = now() from public.task_assignees where task_id = inloop_test.h(1)),
  '"Got it" sent with a time of its own is stamped with the server''s time');
reset role; -- the seed sets when it really happened, with nobody signed in
set local request.jwt.claims = '';
update public.task_assignees set acknowledged_at = now() - interval '2 hours' where task_id = inloop_test.h(1);
select inloop_test.ok((select acknowledged_at = now() - interval '2 hours' from public.task_assignees where task_id = inloop_test.h(1)),
  'with nobody signed in, any "Got it" time is kept');
select inloop_test.as_user('priya');
update public.task_assignees set acknowledged_at = null where task_id = inloop_test.h(1);
update public.task_assignees set acknowledged_at = now() where task_id = inloop_test.h(1); -- a second tap
select inloop_test.ok((select acknowledged_at = now() - interval '2 hours' from public.task_assignees where task_id = inloop_test.h(1))
  and (select count(*) from public.messages where task_id = inloop_test.h(1) and body = 'tapped Got it') = 1,
  '"Got it" can''t be cleared, and a second tap changes nothing and says nothing');

-- The history of H1's status, and reopening only with a reason (B-03)
update public.tasks set status = 'in_progress' where id = inloop_test.h(1);
select inloop_test.as_user('arjun'); -- not on the task, and may ask
select public.ask_for_update(inloop_test.h(1));
select inloop_test.refused($$select public.ask_for_update(inloop_test.h(1))$$, 'asking again within the hour');
reset role; -- the seed moves the ask back to when it really happened
set local request.jwt.claims = '';
update public.tasks set update_asked_at = now() - interval '2 days' where id = inloop_test.h(1);
select inloop_test.as_user('priya');
update public.tasks set status = 'todo' where id = inloop_test.h(1);
update public.tasks set status = 'done' where id = inloop_test.h(1); -- goes for review
select inloop_test.as_user('meera');
select inloop_test.refused($$update public.tasks set status = 'in_progress' where id = inloop_test.h(1)$$,
  'the creator sends work back without saying why', 'To reopen this task, use Reopen and say what needs fixing.');
select inloop_test.as_user('priya');
update public.tasks set status = 'in_progress' where id = inloop_test.h(1); -- takes it back
update public.tasks set status = 'done' where id = inloop_test.h(1);
select inloop_test.as_user('meera');
select public.reopen_task(inloop_test.h(1), 'Add last quarter too.'); -- sends it back
select inloop_test.as_user('priya');
update public.tasks set status = 'done' where id = inloop_test.h(1);
select inloop_test.as_user('meera');
update public.tasks set status = 'done' where id = inloop_test.h(1); -- approves it
select inloop_test.refused($$update public.tasks set status = 'in_progress' where id = inloop_test.h(1)$$,
  'the creator reopens an approved task without saying why', 'To reopen this task, use Reopen and say what needs fixing.');
select inloop_test.refused($$update public.tasks set status = 'in_review' where id = inloop_test.h(1)$$,
  'the creator un-approves a task without saying why', 'To reopen this task, use Reopen and say what needs fixing.');
select public.reopen_task(inloop_test.h(1), 'One figure is off.');
update public.tasks set status = 'done' where id = inloop_test.h(1); -- and closes it herself
reset role;
select inloop_test.ok(inloop_test.history(inloop_test.h(1)) = 'started Priya, update_asked Arjun, to_do Priya, submitted Priya, '
  || 'taken_back Priya, submitted Priya, returned Meera, submitted Priya, approved Meera, reopened Meera, closed Meera',
  'the history keeps every change of status and the ask, each with who made it; refused changes, a refused ask and a restamp add nothing');
select inloop_test.ok(inloop_test.reasons(inloop_test.h(1)) = array['Add last quarter too.', 'One figure is off.']
  and not exists (select 1 from private.task_events where task_id = inloop_test.h(1) and kind in ('returned', 'reopened')
    and reason_id is null),
  'a send-back and a reopen each keep their reason');

-- The history of H2's due date, and a later one only through Extend (D1)
select inloop_test.as_user('meera');
select public.create_task(inloop_test.h(2), 'Ledger check', '', 'medium', inloop_test.today() + 5,
  array[inloop_test.uid('priya'), inloop_test.uid('neel'), inloop_test.uid('meera')]);
reset role; -- nobody signed in: the dashboard, or a script
set local request.jwt.claims = '';
update public.tasks set status = 'in_progress', due_date = inloop_test.today() + 6 where id = inloop_test.h(2);
select inloop_test.ok(inloop_test.history(inloop_test.h(2)) = 'started -, due -'
  and not exists (select 1 from public.messages where task_id = inloop_test.h(2))
  and not exists (select 1 from public.notifications where task_id = inloop_test.h(2) and kind <> 'assigned'),
  'with nobody signed in, the history keeps each change, by no one, and the chat and the bell stay quiet');
select inloop_test.as_user('meera');
select inloop_test.refused($$select public.update_task(inloop_test.h(2), 'Ledger check', '', 'medium', null, inloop_test.today() + 7,
  '{}', false, array[inloop_test.uid('priya'), inloop_test.uid('neel'), inloop_test.uid('meera')])$$,
  'the creator moves the due date later by editing the task', 'To move the due date later, use Extend and say why.');
select inloop_test.refused($$update public.tasks set due_date = inloop_test.today() + 7 where id = inloop_test.h(2)$$,
  'the creator moves the due date later straight in the table', 'To move the due date later, use Extend and say why.');
select public.update_task(inloop_test.h(2), 'Ledger check', '', 'medium', null, inloop_test.today() + 4, '{}', false,
  array[inloop_test.uid('priya'), inloop_test.uid('neel'), inloop_test.uid('meera')]); -- earlier
select public.update_task(inloop_test.h(2), 'Ledger check', '', 'medium', null, null, '{}', false,
  array[inloop_test.uid('priya'), inloop_test.uid('neel'), inloop_test.uid('meera')]); -- none
select inloop_test.refused($$select public.update_task(inloop_test.h(2), 'Ledger check', '', 'medium', null, inloop_test.today() + 9,
  '{}', false, array[inloop_test.uid('priya'), inloop_test.uid('neel'), inloop_test.uid('meera')])$$,
  'the creator removes the due date, then sets a later one', 'To move the due date later, use Extend and say why.');
reset role; -- a script sets it, with nobody signed in
set local request.jwt.claims = '';
update public.tasks set due_date = inloop_test.today() + 9 where id = inloop_test.h(2);
select inloop_test.as_user('meera');

-- Extend: who may, and when
select inloop_test.refused($$select public.extend_due_date(inloop_test.h(2), inloop_test.today() + 12, '  ')$$,
  'extending without saying why', 'Say why it needs more time.');
select inloop_test.refused($$select public.extend_due_date(inloop_test.h(2), inloop_test.today() + 8, 'More time')$$,
  'extending to an earlier date', 'Choose a date after the current due date.');
select inloop_test.refused($$select public.extend_due_date(inloop_test.h(2), null, 'More time')$$,
  'extending to no date', 'Choose a date after the current due date.');
select inloop_test.refused($$select public.extend_due_date(inloop_test.h(1), inloop_test.today() + 5, 'More time')$$,
  'extending a done task', 'This task is done or in the bin, so its due date can’t move later.');
select inloop_test.as_user('priya'); -- on the task, but didn't give it
select inloop_test.refused($$select public.extend_due_date(inloop_test.h(2), inloop_test.today() + 12, 'I need more time')$$,
  'an assignee extends their own deadline', 'Only the person who gave this task can move its due date.');
select inloop_test.as_user('arjun'); -- Top Management sees the task, but didn't give it
select inloop_test.refused($$select public.extend_due_date(inloop_test.h(2), inloop_test.today() + 12, 'More time')$$,
  'Top Management extends a task someone else gave', 'Only the person who gave this task can move its due date.');

-- Extend: the move and its reason go into the chat and the history, and the assignees hear it
reset role; -- what happened so far on H2, a minute ago
update public.notifications set created_at = created_at - interval '1 minute' where task_id = inloop_test.h(2);
select inloop_test.as_user('meera');
select public.extend_due_date(inloop_test.h(2), inloop_test.today() + 12, '  Waiting on the bank statement. ');
select public.extend_due_date(inloop_test.h(2), inloop_test.today() + 12, '  Waiting on the bank statement. '); -- a retry
reset role;
select inloop_test.ok((select due_date = inloop_test.today() + 12 from public.tasks where id = inloop_test.h(2))
  and inloop_test.moves(inloop_test.h(2)) = '- 5 to 6, Meera 6 to 4, Meera 4 to none, - none to 9, Meera 9 to 12'
  and inloop_test.reasons(inloop_test.h(2)) = array['Waiting on the bank statement.'],
  'the history keeps every change of due date with the old and new dates, and an extension''s reason, once');
select inloop_test.ok((select array_agg(kind || ' ' || body order by created_at) from public.messages where task_id = inloop_test.h(2))
  = array['activity changed the due date to ' || to_char(inloop_test.today() + 4, 'FMDD Mon'), 'activity removed the due date',
    'activity extended the due date from ' || to_char(inloop_test.today() + 9, 'FMDD Mon') || ' to '
      || to_char(inloop_test.today() + 12, 'FMDD Mon'), 'text Waiting on the bank statement.'],
  'an extension shows in the chat once, as an extension from the date it had, with its reason');
select inloop_test.ok((select string_agg(t.name || ' from ' || a.full_name || ': ' || n.preview, ', ' order by t.name)
    from public.notifications n join inloop_test.people t on t.id = n.user_id join public.profiles a on a.id = n.actor_id
    where n.task_id = inloop_test.h(2) and n.kind = 'extended')
  = 'neel from Meera: Now due ' || to_char(inloop_test.today() + 12, 'Dy FMDD Mon')
    || ', priya from Meera: Now due ' || to_char(inloop_test.today() + 12, 'Dy FMDD Mon'),
  'each assignee but the creator gets one extended row, with the new date');
-- Priya's other rows, an hour ago, so the latest 30 in her bell surely hold H2's.
update public.notifications set created_at = created_at - interval '1 hour'
where user_id = inloop_test.uid('priya') and task_id <> inloop_test.h(2);
select inloop_test.as_user('priya');
select inloop_test.ok(inloop_test.bell(inloop_test.h(2)) = array['assigned', 'extended']
  and (select r->'actor'->>'full_name' = 'Meera' and r->>'preview' = 'Now due ' || to_char(inloop_test.today() + 12, 'Dy FMDD Mon')
    from inloop_test.bell_row(inloop_test.h(2), 'extended') r),
  'the bell shows who extended the task and the new date; the chat row with its line and reason steps back');
set role service_role;
select inloop_test.ok((select public.push_target(n.id)->>'text' = 'Now due ' || to_char(inloop_test.today() + 12, 'Dy FMDD Mon')
    from public.notifications n where n.user_id = inloop_test.uid('priya') and n.task_id = inloop_test.h(2) and n.kind = 'extended')
  and (select public.push_target(n.id) is null from public.notifications n
    where n.user_id = inloop_test.uid('priya') and n.task_id = inloop_test.h(2) and n.kind = 'message'),
  'an extension pops up once, with the new date');

-- Reasons stay as written: the giver can't soften or wipe them afterwards, even within 15 minutes
reset role;
select set_config('inloop_test.reason', (select reason_id::text from private.task_events
  where task_id = inloop_test.h(2) and reason_id is not null order by id desc limit 1), true);
select inloop_test.as_user('meera');
select inloop_test.refused($$select public.edit_message(current_setting('inloop_test.reason')::uuid, 'The bank is slow.')$$,
  'the giver edits an extension''s reason', 'This is the reason for sending work back or moving its due date, so it stays as written.');
select inloop_test.refused($$select public.delete_message(current_setting('inloop_test.reason')::uuid)$$,
  'the giver deletes an extension''s reason', 'This is the reason for sending work back or moving its due date, so it stays as written.');

-- A removed due date doesn't reset the clock: a later one set again is an extension (D1). H13 had a
-- date and lost it; H14 never had one.
select public.create_task(inloop_test.h(13), 'Vendor recon', '', 'medium', inloop_test.today() + 5, array[inloop_test.uid('priya')]);
select public.update_task(inloop_test.h(13), 'Vendor recon', '', 'medium', null, null, '{}', false, array[inloop_test.uid('priya')]);
select inloop_test.refused($$select public.update_task(inloop_test.h(13), 'Vendor recon', '', 'medium', null, inloop_test.today() + 8,
  '{}', false, array[inloop_test.uid('priya')])$$,
  'a later date set again after removing the date, without Extend', 'To move the due date later, use Extend and say why.');
select inloop_test.refused($$select public.extend_due_date(inloop_test.h(13), inloop_test.today() + 5, 'More time')$$,
  'extending to the date it had before', 'Choose a date after the current due date.');
select public.extend_due_date(inloop_test.h(13), inloop_test.today() + 8, 'The vendor sent a revised statement.');
select public.create_task(inloop_test.h(14), 'No date yet', '', 'low', null, array[inloop_test.uid('priya')]);
select inloop_test.refused($$select public.extend_due_date(inloop_test.h(14), inloop_test.today() + 3, 'More time')$$,
  'extending a task that never had a due date', 'This task has no due date to extend.');
select public.update_task(inloop_test.h(14), 'No date yet', '', 'low', null, inloop_test.today() + 3, '{}', false,
  array[inloop_test.uid('priya')]); -- its first date
reset role;
select inloop_test.ok(inloop_test.moves(inloop_test.h(13)) = 'Meera 5 to none, Meera none to 8'
  and inloop_test.reasons(inloop_test.h(13)) = array['The vendor sent a revised statement.']
  and (select due_date = inloop_test.today() + 3 from public.tasks where id = inloop_test.h(14)),
  'after a removal, a later date is an extension with its reason; a first date is not');

-- The bin: only the creator and Top Management see a binned task (B-01)
select inloop_test.as_user('neel');
select public.create_task(inloop_test.h(3), 'Dock keys', '', 'low', inloop_test.today() + 3, array[inloop_test.uid('tara')]);
select inloop_test.as_user('meera'); -- above Neel, who gave it, and Tara, who has it
select inloop_test.ok(exists (select 1 from public.tasks where id = inloop_test.h(3)), 'a manager sees work given below them');
select inloop_test.as_user('neel');
select public.bin_task(inloop_test.h(3));
select inloop_test.refused($$select public.extend_due_date(inloop_test.h(3), inloop_test.today() + 4, 'The keys are with security.')$$,
  'extending a binned task', 'This task is done or in the bin, so its due date can’t move later.');
select inloop_test.ok(exists (select 1 from public.task_list(true) where id = inloop_test.h(3)), 'the creator keeps a binned task');
select inloop_test.as_user('arjun');
select inloop_test.ok(exists (select 1 from public.task_list(true) where id = inloop_test.h(3)), 'so does Top Management, to restore it');
select inloop_test.as_user('meera');
select inloop_test.ok(not exists (select 1 from public.tasks where id = inloop_test.h(3))
  and not exists (select 1 from public.task_assignees where task_id = inloop_test.h(3)),
  'a manager above the people on a binned task no longer sees it, or who is on it');

-- Deadline alerts: the daily reminders
select public.create_task(inloop_test.h(4), 'Due in 2 days', '', 'low', inloop_test.today() + 2,
  array[inloop_test.uid('priya'), inloop_test.uid('neel')]);
select public.create_task(inloop_test.h(5), 'Due in 2 days, hers too', '', 'low', inloop_test.today() + 2,
  array[inloop_test.uid('priya'), inloop_test.uid('meera')]);
select public.create_task(inloop_test.h(6), 'Due tomorrow', '', 'low', inloop_test.today() + 1,
  array[inloop_test.uid('priya'), inloop_test.uid('neel')]);
select public.create_task(inloop_test.h(7), 'Due yesterday', '', 'low', inloop_test.today() - 1,
  array[inloop_test.uid('priya'), inloop_test.uid('neel')]);
select public.create_task(inloop_test.h(8), 'In review', '', 'low', inloop_test.today() + 2, array[inloop_test.uid('priya')]);
select public.create_task(inloop_test.h(9), 'Done', '', 'low', inloop_test.today() + 1, array[inloop_test.uid('priya')]);
select public.create_task(inloop_test.h(10), 'In the bin', '', 'low', inloop_test.today() - 1, array[inloop_test.uid('priya')]);
update public.tasks set status = 'done' where id = inloop_test.h(9);
select public.bin_task(inloop_test.h(10));
select inloop_test.as_user('priya');
update public.tasks set status = 'in_progress' where id in (inloop_test.h(5), inloop_test.h(7));
update public.tasks set status = 'done' where id = inloop_test.h(8); -- goes for review
reset role; -- work given by or to people who have left, as a slip elsewhere might leave it
set local request.jwt.claims = '';
insert into public.tasks (id, title, created_by, due_date) values
  (inloop_test.h(11), 'Left behind', inloop_test.uid('ravi'), inloop_test.today() + 2),
  (inloop_test.h(12), 'Left behind, late', inloop_test.uid('ravi'), inloop_test.today() - 1);
insert into public.task_assignees (task_id, user_id)
values (inloop_test.h(11), inloop_test.uid('priya')), (inloop_test.h(11), inloop_test.uid('dev')), (inloop_test.h(12), inloop_test.uid('priya'));
select private.send_due_reminders(); -- as pg_cron runs it, with nobody signed in
select private.send_due_reminders(); -- again the same day
select inloop_test.ok(inloop_test.reminders(inloop_test.h(4)) = 'due_in_2_days meera, due_in_2_days neel, due_in_2_days priya'
  and inloop_test.reminders(inloop_test.h(5)) = 'due_in_2_days meera, due_in_2_days priya'
  and inloop_test.reminders(inloop_test.h(6)) = 'due_soon neel, due_soon priya'
  and inloop_test.reminders(inloop_test.h(7)) = 'overdue meera'
  and inloop_test.reminders(inloop_test.h(8)) || inloop_test.reminders(inloop_test.h(9)) || inloop_test.reminders(inloop_test.h(10)) = ''
  and inloop_test.reminders(inloop_test.h(11)) = 'due_in_2_days priya' and inloop_test.reminders(inloop_test.h(12)) = '',
  'in 2 days a task''s people and its giver hear once each, tomorrow its people, a day late its giver; nothing in review, done '
  || 'or in the bin, nothing for people who left, and nothing more from a second run');
select inloop_test.ok((select preview from public.notifications where task_id = inloop_test.h(7) and kind = 'overdue')
  = 'In progress · Neel, Priya', 'the overdue row says where the task stands and who has it');
-- Their other rows, an hour ago, so the latest 30 in the bell surely hold these.
update public.notifications set created_at = created_at - interval '1 hour'
where (user_id = inloop_test.uid('meera') and task_id <> inloop_test.h(7)) or (user_id = inloop_test.uid('priya') and task_id <> inloop_test.h(4));
select inloop_test.as_user('meera');
select inloop_test.ok((select r->>'preview' = 'In progress · Neel, Priya' and r->'actor' = 'null'
  from inloop_test.bell_row(inloop_test.h(7), 'overdue') r), 'the giver''s bell shows the overdue task');
select inloop_test.as_user('priya');
select inloop_test.ok(inloop_test.bell(inloop_test.h(4)) = array['assigned', 'due_in_2_days'], 'the people on it see the 2-day reminder');

reset role; -- every send-back, reopen and extension by a person in this file kept its reason
select inloop_test.ok(not exists (select 1 from private.task_events e join public.tasks t on t.id = e.task_id
  where t.created_by in (select id from inloop_test.people) and e.actor_id is not null and e.reason_id is null
    and (e.kind in ('returned', 'reopened') or (e.kind = 'due' and e.new_due > e.old_due))),
  'a send-back, reopen or extension without its reason');

reset role;
\o

-- The KPI page: person_kpis (Phase 4) -----------------------------------------------------------------
-- Tara's last month (she is in Lower management under Neel, under Meera, under Arjun), written straight
-- into the tables as it happened, the way the seed restamps history. Tasks E1–E9: E1–E4 and E6–E8 from
-- Neel, E5 from Arjun, E9 her own; besides those she has Neel's "Dock rota", Arjun's private "Tara's
-- pay" and Neel's binned "Dock keys" from the checks above. Who may look, the period, which text may
-- leave, what a manager doesn't see, and what each task comes back with. Only these tasks are counted,
-- so this also holds on a database with real people.
--   E1 Bank reconciliation   due -10   handed in -12, approved -11 (early, first time); 150 of 120 min
--   E2 GST filing            due -8, extended to -6 (with why); handed in -6, approved -4: on the date,
--                            late against the first; Neel's review made it late
--   E3 Vendor statements     due -18   handed in -20, taken back, -19, sent back (why), -16: 2 late
--   E4 Petty cash            no due    closed by Neel -7
--   E5 Payroll inputs        due -10   handed in -11, approved, reopened by Arjun (why), -8: 2 late
--   E6 Audit notes           due -3    in progress (overdue); Neel asked for an update -2, she wrote 2h later
--   E7 Fixed assets          due -1    in review since -2 (overdue, D3)
--   E8 Insurance renewals    due +5    to do, no Got it yet
--   E9 My notes              her own, closed -3; 60 min

\o /dev/null
reset role;
set local request.jwt.claims = '';
create function inloop_test.kpi_task(p_n int) returns uuid language sql immutable as $$
  select ('e0000000-0000-0000-0000-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function inloop_test.kpi_msg(p_n int) returns uuid language sql immutable as $$
  select ('e1000000-0000-0000-0000-' || lpad(p_n::text, 12, '0'))::uuid $$;
-- p_day days from today at p_time, company time.
create function inloop_test.kpi_at(p_day int, p_time text default '10:00') returns timestamptz language sql stable as $$
  select ((inloop_test.today() + p_day)::text || ' ' || p_time)::timestamp at time zone 'Asia/Kolkata' $$;
-- Days from today of a timestamp or a date in a result ('-' for none).
create function inloop_test.kpi_day(p_value text) returns text language sql stable as $$
  select coalesce(((p_value::timestamptz at time zone 'Asia/Kolkata')::date - inloop_test.today())::text, '-') $$;
-- One task from the last person_kpis result (kept in inloop_test.kpi) in a line, days from today and
-- first names, e.g. 'due -10, given -15 by Neel, Got it 30 min, done -11, 150/120 min, 2 msgs 1 reply |
-- started Tara -14, submitted Tara -12, approved Neel -11'.
create function inloop_test.kpi_line(p_list text, p_task uuid) returns text language sql stable as $$
  select concat_ws(', ', 'due ' || coalesce(((r->>'due_date')::date - inloop_test.today())::text, 'none'),
      'given ' || inloop_test.kpi_day(coalesce(r->>'assigned_at', r->>'created_at')) || ' by '
        || (select split_part(full_name, ' ', 1) from public.profiles where id = (r->>'created_by')::uuid),
      'Got it ' || coalesce(extract(epoch from (r->>'acknowledged_at')::timestamptz - (r->>'assigned_at')::timestamptz)::int / 60 || ' min', 'not yet'),
      'done ' || inloop_test.kpi_day(r->>'completed_at'),
      (r->>'minutes') || '/' || coalesce(r->>'planned_min', '-') || ' min',
      jsonb_array_length(r->'msgs') || ' msgs ' || (select count(*) from jsonb_array_elements(r->'msgs') m where (m->>'reply')::boolean) || ' reply')
    || ' | ' || coalesce((
      select string_agg(e->>'kind' || ' ' || coalesce(split_part(p.full_name, ' ', 1), '-') || ' ' || inloop_test.kpi_day(e->>'at')
        || case when e->>'kind' = 'due' then ' (' || inloop_test.kpi_day(e->>'old_due') || ' to ' || inloop_test.kpi_day(e->>'new_due') || ')' else '' end
        || coalesce(': ' || (e->>'reason'), ''), ', ' order by o)
      from jsonb_array_elements(r->'events') with ordinality x(e, o) left join public.profiles p on p.id = (e->>'actor_id')::uuid), '')
  from jsonb_array_elements(current_setting('inloop_test.kpi')::jsonb -> p_list) r
  where r->>'id' = p_task::text $$;
-- The ids of a list in the last result, by title.
create function inloop_test.kpi_titles(p_list text) returns text language sql stable as $$
  select coalesce(string_agg(r->>'title', ', ' order by r->>'title'), '')
  from jsonb_array_elements(current_setting('inloop_test.kpi')::jsonb -> p_list) r $$;
-- Keep person_kpis' result for the checks after it (as whoever is signed in).
create function inloop_test.kpi_keep(p_name text, p_days int default 29) returns void language sql as $$
  select set_config('inloop_test.kpi', public.person_kpis(inloop_test.uid(p_name), inloop_test.today() - p_days, inloop_test.today())::text, true) $$;
grant execute on all functions in schema inloop_test to authenticated, anon;

insert into public.tasks (id, title, created_by, due_date, status, created_at, completed_at) values
  (inloop_test.kpi_task(1), 'Bank reconciliation', inloop_test.uid('neel'), inloop_test.today() - 10, 'done', inloop_test.kpi_at(-15, '09:00'), inloop_test.kpi_at(-11)),
  (inloop_test.kpi_task(2), 'GST filing', inloop_test.uid('neel'), inloop_test.today() - 6, 'done', inloop_test.kpi_at(-14, '09:00'), inloop_test.kpi_at(-4, '16:00')),
  (inloop_test.kpi_task(3), 'Vendor statements', inloop_test.uid('neel'), inloop_test.today() - 18, 'done', inloop_test.kpi_at(-25, '09:00'), inloop_test.kpi_at(-16, '15:00')),
  (inloop_test.kpi_task(4), 'Petty cash', inloop_test.uid('neel'), null, 'done', inloop_test.kpi_at(-10, '09:00'), inloop_test.kpi_at(-7)),
  (inloop_test.kpi_task(5), 'Payroll inputs', inloop_test.uid('arjun'), inloop_test.today() - 10, 'done', inloop_test.kpi_at(-20, '09:00'), inloop_test.kpi_at(-8, '11:00')),
  (inloop_test.kpi_task(6), 'Audit notes', inloop_test.uid('neel'), inloop_test.today() - 3, 'in_progress', inloop_test.kpi_at(-5, '09:00'), null),
  (inloop_test.kpi_task(7), 'Fixed assets', inloop_test.uid('neel'), inloop_test.today() - 1, 'in_review', inloop_test.kpi_at(-4, '09:00'), null),
  (inloop_test.kpi_task(8), 'Insurance renewals', inloop_test.uid('neel'), inloop_test.today() + 5, 'todo', inloop_test.kpi_at(-1, '09:00'), null),
  (inloop_test.kpi_task(9), 'My notes', inloop_test.uid('tara'), null, 'done', inloop_test.kpi_at(-3, '09:00'), inloop_test.kpi_at(-3));
insert into public.task_assignees (task_id, user_id, created_at, acknowledged_at, planned_min) values
  (inloop_test.kpi_task(1), inloop_test.uid('tara'), inloop_test.kpi_at(-15, '09:00'), inloop_test.kpi_at(-15, '09:30'), 120),
  (inloop_test.kpi_task(2), inloop_test.uid('tara'), inloop_test.kpi_at(-14, '09:00'), inloop_test.kpi_at(-14, '13:00'), null),
  (inloop_test.kpi_task(3), inloop_test.uid('tara'), inloop_test.kpi_at(-25, '09:00'), inloop_test.kpi_at(-25, '09:05'), null),
  (inloop_test.kpi_task(4), inloop_test.uid('tara'), inloop_test.kpi_at(-10, '09:00'), inloop_test.kpi_at(-10, '10:00'), null),
  (inloop_test.kpi_task(5), inloop_test.uid('tara'), inloop_test.kpi_at(-20, '09:00'), inloop_test.kpi_at(-20, '10:00'), null),
  (inloop_test.kpi_task(6), inloop_test.uid('tara'), inloop_test.kpi_at(-5, '09:00'), inloop_test.kpi_at(-5, '09:10'), null),
  (inloop_test.kpi_task(7), inloop_test.uid('tara'), inloop_test.kpi_at(-4, '09:00'), inloop_test.kpi_at(-4, '09:20'), null),
  (inloop_test.kpi_task(8), inloop_test.uid('tara'), inloop_test.kpi_at(-1, '09:00'), null, null),
  (inloop_test.kpi_task(9), inloop_test.uid('tara'), inloop_test.kpi_at(-3, '09:00'), inloop_test.kpi_at(-3, '09:00'), null);
-- Chat: an ordinary message carrying a secret phrase from each of them, the reasons, and her other
-- messages (one a reply, one deleted). E7's earlier due date points at a deleted message, and E1's
-- hand-in at the secret one: neither is a reason that may leave.
insert into public.messages (id, task_id, sender_id, body, reply_to_id, created_at, deleted_at) values
  (inloop_test.kpi_msg(1), inloop_test.kpi_task(1), inloop_test.uid('tara'), 'SECRET-PHRASE-42 is the vendor code', null, inloop_test.kpi_at(-14, '12:00'), null),
  (inloop_test.kpi_msg(2), inloop_test.kpi_task(1), inloop_test.uid('tara'), 'Sheet is in the folder', inloop_test.kpi_msg(1), inloop_test.kpi_at(-13, '12:00'), null),
  (inloop_test.kpi_msg(3), inloop_test.kpi_task(2), inloop_test.uid('neel'), 'Use SECRET-PHRASE-42 to log in', null, inloop_test.kpi_at(-13, '11:00'), null),
  (inloop_test.kpi_msg(4), inloop_test.kpi_task(2), inloop_test.uid('neel'), 'Client moved the meeting.', null, inloop_test.kpi_at(-9), null),
  (inloop_test.kpi_msg(5), inloop_test.kpi_task(3), inloop_test.uid('neel'), 'Totals don''t match.', null, inloop_test.kpi_at(-18), null),
  (inloop_test.kpi_msg(6), inloop_test.kpi_task(5), inloop_test.uid('arjun'), 'One figure is off.', null, inloop_test.kpi_at(-9), null),
  (inloop_test.kpi_msg(7), inloop_test.kpi_task(7), inloop_test.uid('neel'), 'SECRET-PHRASE-42, deleted', null, inloop_test.kpi_at(-3), inloop_test.kpi_at(-3, '10:05')),
  (inloop_test.kpi_msg(8), inloop_test.kpi_task(6), inloop_test.uid('tara'), 'On it, sending tonight.', null, inloop_test.kpi_at(-2, '12:00'), null),
  (inloop_test.kpi_msg(9), inloop_test.kpi_task(6), inloop_test.uid('tara'), '', null, inloop_test.kpi_at(-2, '12:10'), inloop_test.kpi_at(-2, '12:12')),
  (inloop_test.kpi_msg(10), inloop_test.kpi_task(9), inloop_test.uid('tara'), 'Note to self', null, inloop_test.kpi_at(-3, '09:30'), null);
insert into private.task_events (task_id, kind, actor_id, old_due, new_due, reason_id, created_at)
select inloop_test.kpi_task(n), kind, inloop_test.uid(who), inloop_test.today() + old_due, inloop_test.today() + new_due, inloop_test.kpi_msg(reason),
  inloop_test.kpi_at(day, at)
from (values
  (1, 'started', 'tara', -14, '10:00', null, null, null), (1, 'submitted', 'tara', -12, '11:00', null, null, 1),
  (1, 'approved', 'neel', -11, '10:00', null, null, null),
  (2, 'started', 'tara', -13, '10:00', null, null, null), (2, 'due', 'neel', -9, '10:00', -8, -6, 4),
  (2, 'submitted', 'tara', -6, '16:00', null, null, null), (2, 'approved', 'neel', -4, '16:00', null, null, null),
  (3, 'submitted', 'tara', -20, '10:00', null, null, null), (3, 'taken_back', 'tara', -20, '12:00', null, null, null),
  (3, 'submitted', 'tara', -19, '10:00', null, null, null), (3, 'returned', 'neel', -18, '10:00', null, null, 5),
  (3, 'submitted', 'tara', -16, '10:00', null, null, null), (3, 'approved', 'neel', -16, '15:00', null, null, null),
  (4, 'closed', 'neel', -7, '10:00', null, null, null),
  (5, 'submitted', 'tara', -11, '10:00', null, null, null), (5, 'approved', 'arjun', -11, '12:00', null, null, null),
  (5, 'reopened', 'arjun', -9, '10:00', null, null, 6), (5, 'submitted', 'tara', -8, '10:00', null, null, null),
  (5, 'approved', 'arjun', -8, '11:00', null, null, null),
  (6, 'started', 'tara', -4, '10:00', null, null, null), (6, 'update_asked', 'neel', -2, '10:00', null, null, null),
  (7, 'due', 'neel', -3, '10:00', 0, -1, 7), (7, 'submitted', 'tara', -2, '10:00', null, null, null),
  (9, 'closed', 'tara', -3, '10:00', null, null, null)
) v (n, kind, who, day, at, old_due, new_due, reason);
-- Her time: 150 minutes on E1, 60 on her own E9, 45 on Arjun's private task and 20 on the binned one.
insert into public.time_entries (task_id, user_id, started_at, minutes) values
  (inloop_test.kpi_task(1), inloop_test.uid('tara'), inloop_test.kpi_at(-14), 150),
  (inloop_test.kpi_task(9), inloop_test.uid('tara'), inloop_test.kpi_at(-3), 60),
  (inloop_test.deep(2), inloop_test.uid('tara'), inloop_test.kpi_at(-2), 45),
  (inloop_test.h(3), inloop_test.uid('tara'), inloop_test.kpi_at(-2), 20);

-- Who may look: Top Management at anyone, a manager at the people below them, nobody else
select inloop_test.ok(not has_function_privilege('anon', 'public.person_kpis(uuid, date, date)', 'execute')
  and has_function_privilege('authenticated', 'public.person_kpis(uuid, date, date)', 'execute'),
  'visitors read someone''s numbers, or signed-in people can''t ask');
select inloop_test.as_user('arjun');
select inloop_test.kpi_keep('tara');
select inloop_test.kpi_keep('neel');
select inloop_test.as_user('nina'); -- Top Management too
select inloop_test.kpi_keep('tara');
select inloop_test.as_user('meera'); -- Tara is two below her, Neel one
select inloop_test.kpi_keep('tara');
select inloop_test.kpi_keep('neel');
select inloop_test.as_user('neel');
select inloop_test.kpi_keep('tara');
select inloop_test.refused($$select inloop_test.kpi_keep('meera')$$, 'a manager reads their own manager''s numbers',
  'You can see the numbers of the people below you.');
select inloop_test.as_user('meera');
select inloop_test.refused($$select inloop_test.kpi_keep('meera')$$, 'a manager reads their own numbers',
  'You can see the numbers of the people below you.');
select inloop_test.as_user('sanjay'); -- a manager beside Meera
select inloop_test.refused($$select inloop_test.kpi_keep('tara')$$, 'a manager reads another team''s numbers',
  'You can see the numbers of the people below you.');
select inloop_test.refused($$select inloop_test.kpi_keep('meera')$$, 'a manager reads a peer''s numbers',
  'You can see the numbers of the people below you.');
select inloop_test.as_user('tara');
select inloop_test.refused($$select inloop_test.kpi_keep('tara')$$, 'an employee reads their own numbers',
  'You can see the numbers of the people below you.');
select inloop_test.as_user('priya');
select inloop_test.refused($$select inloop_test.kpi_keep('aman')$$, 'an employee reads another''s numbers',
  'You can see the numbers of the people below you.');
select inloop_test.as_user('ravi'); -- deactivated, with a session that is still valid
select inloop_test.refused($$select inloop_test.kpi_keep('tara')$$, 'someone deactivated reads numbers',
  'You can see the numbers of the people below you.');
select inloop_test.as_user('arjun');
select inloop_test.refused($$select public.person_kpis(gen_random_uuid(), inloop_test.today() - 29, inloop_test.today())$$,
  'numbers for someone who doesn''t exist', 'You can see the numbers of the people below you.');

-- The period: from ≤ to ≤ today, at most 2 years
select public.person_kpis(inloop_test.uid('tara'), (inloop_test.today() - interval '2 years')::date, inloop_test.today()); -- exactly 2 years
select inloop_test.refused($$select public.person_kpis(inloop_test.uid('tara'), inloop_test.today(), inloop_test.today() - 1)$$,
  'a period that ends before it starts', 'Choose a period of up to 2 years that ends today or earlier.');
select inloop_test.refused($$select public.person_kpis(inloop_test.uid('tara'), inloop_test.today() - 5, inloop_test.today() + 1)$$,
  'a period that ends after today', 'Choose a period of up to 2 years that ends today or earlier.');
select inloop_test.refused($$select public.person_kpis(inloop_test.uid('tara'), (inloop_test.today() - interval '2 years')::date - 1, inloop_test.today())$$,
  'a period over 2 years', 'Choose a period of up to 2 years that ends today or earlier.');
select inloop_test.refused($$select public.person_kpis(inloop_test.uid('tara'), null, inloop_test.today())$$,
  'a period with no start', 'Choose a period of up to 2 years that ends today or earlier.');

-- What leaves: no chat text, except why work was sent back, reopened or given more time
select inloop_test.kpi_keep('tara');
select inloop_test.ok(current_setting('inloop_test.kpi') not like '%SECRET-PHRASE-42%'
  and current_setting('inloop_test.kpi') not like '%vendor code%' and current_setting('inloop_test.kpi') not like '%Sheet is in%'
  and current_setting('inloop_test.kpi') not like '%On it, sending%' and current_setting('inloop_test.kpi') not like '%Note to self%',
  'a chat message''s text leaves person_kpis (hers, her manager''s, a deleted one, or one pointed at as if it were a reason)');
select inloop_test.ok(current_setting('inloop_test.kpi') like '%Client moved the meeting.%'
  and current_setting('inloop_test.kpi') like '%Totals don''t match.%' and current_setting('inloop_test.kpi') like '%One figure is off.%',
  'the reasons for an extension, a send-back and a reopen are missing');
select inloop_test.kpi_keep('neel');
select inloop_test.ok(current_setting('inloop_test.kpi') not like '%SECRET-PHRASE-42%'
  and current_setting('inloop_test.kpi') like '%Client moved the meeting.%',
  'the giver''s numbers: no chat text either, and the reasons he gave');

-- What a manager sees: the tasks they can see; from the bin, only work done (Dock keys, with Tara's 20
-- minutes on it: done work always counts, the owner, 27 Oct)
select inloop_test.as_user('arjun');
select inloop_test.kpi_keep('tara');
select inloop_test.ok(inloop_test.kpi_titles('tasks') = 'Audit notes, Bank reconciliation, Dock keys, Dock rota, Fixed assets, GST filing, '
  || 'Insurance renewals, My notes, Payroll inputs, Petty cash, Tara''s pay, Vendor statements'
  and (select sum((d->>'minutes')::int) from jsonb_array_elements(current_setting('inloop_test.kpi')::jsonb -> 'time') d) = 275,
  'Top Management: all her tasks and time, the private task too, and the binned task she worked on');
select inloop_test.as_user('meera');
select inloop_test.kpi_keep('tara');
select inloop_test.ok(inloop_test.kpi_titles('tasks') = 'Audit notes, Bank reconciliation, Dock keys, Dock rota, Fixed assets, GST filing, '
  || 'Insurance renewals, My notes, Payroll inputs, Petty cash, Vendor statements'
  and (select string_agg(((d->>'day')::date - inloop_test.today()) || ' ' || (d->>'minutes'), ', ' order by d->>'day')
    from jsonb_array_elements(current_setting('inloop_test.kpi')::jsonb -> 'time') d) = '-14 150, -3 60, -2 20',
  'a manager: not Top Management''s private task or its time; the binned task she worked on stays');

-- What each task comes back with (as Meera)
select inloop_test.ok((select array_agg(k order by k) from jsonb_object_keys(current_setting('inloop_test.kpi')::jsonb) k)
  = array['given', 'leave', 'people', 'period', 'person', 'reviews_baseline', 'tasks', 'time'], -- leave: 20261027120000_leave_owner.sql
  'person_kpis returns {period, person, tasks, given, time, leave, people, reviews_baseline}');
select inloop_test.ok((select p->>'full_name' = 'Tara' and p->>'role' = 'employee' and p->>'layer' = 'Lower management'
    and p->'manager'->>'full_name' = 'Neel' and p->'departments' = '[]' and p->>'deactivated_at' is null
  from (select current_setting('inloop_test.kpi')::jsonb -> 'person' p) x)
  and current_setting('inloop_test.kpi')::jsonb -> 'period'
    = jsonb_build_object('from', inloop_test.today() - 29, 'to', inloop_test.today(), 'today', inloop_test.today(),
      'since', least(inloop_test.today() - 29, date_trunc('week', inloop_test.today()::timestamp)::date - 77)),
  'the person, with their layer and manager, and the period, reaching back over the 12 weeks of the trend');
select inloop_test.ok(inloop_test.kpi_line('tasks', inloop_test.kpi_task(1)) = 'due -10, given -15 by Neel, Got it 30 min, done -11, 150/120 min, 2 msgs 1 reply'
    || ' | started Tara -14, submitted Tara -12, approved Neel -11',
  'E1: handed in 2 days early, approved the next day, first time; over its plan; her two messages, one a reply');
select inloop_test.ok(inloop_test.kpi_line('tasks', inloop_test.kpi_task(2)) = 'due -6, given -14 by Neel, Got it 240 min, done -4, 0/- min, 0 msgs 0 reply'
    || ' | started Tara -13, due Neel -9 (-8 to -6): Client moved the meeting., submitted Tara -6, approved Neel -4',
  'E2: extended 2 days with its reason; handed in on the new date (2 late against the first), approved 2 days after it');
select inloop_test.ok(inloop_test.kpi_line('tasks', inloop_test.kpi_task(3)) = 'due -18, given -25 by Neel, Got it 5 min, done -16, 0/- min, 0 msgs 0 reply'
    || ' | submitted Tara -20, taken_back Tara -20, submitted Tara -19, returned Neel -18: Totals don''t match., submitted Tara -16, approved Neel -16',
  'E3: a take-back, a send-back with its reason, handed in again 2 days late');
select inloop_test.ok(inloop_test.kpi_line('tasks', inloop_test.kpi_task(4)) = 'due none, given -10 by Neel, Got it 60 min, done -7, 0/- min, 0 msgs 0 reply | closed Neel -7'
  and inloop_test.kpi_line('tasks', inloop_test.kpi_task(5)) = 'due -10, given -20 by Arjun, Got it 60 min, done -8, 0/- min, 0 msgs 0 reply'
    || ' | submitted Tara -11, approved Arjun -11, reopened Arjun -9: One figure is off., submitted Tara -8, approved Arjun -8',
  'E4: no deadline, closed without a review; E5: reopened by Arjun with his reason, handed in again 2 days late');
select inloop_test.ok(inloop_test.kpi_line('tasks', inloop_test.kpi_task(6)) = 'due -3, given -5 by Neel, Got it 10 min, done -, 0/- min, 1 msgs 0 reply'
    || ' | started Tara -4, update_asked Neel -2'
  and inloop_test.kpi_line('tasks', inloop_test.kpi_task(7)) = 'due -1, given -4 by Neel, Got it 20 min, done -, 0/- min, 0 msgs 0 reply'
    || ' | due Neel -3 (0 to -1), submitted Tara -2'
  and inloop_test.kpi_line('tasks', inloop_test.kpi_task(8)) = 'due 5, given -1 by Neel, Got it not yet, done -, 0/- min, 0 msgs 0 reply | '
  and inloop_test.kpi_line('tasks', inloop_test.kpi_task(9)) = 'due none, given -3 by Tara, Got it 0 min, done -3, 60/- min, 1 msgs 0 reply | closed Tara -3',
  'E6–E9: open work with its history (a deleted message isn''t counted, nor is a deleted reason shown); her own task with its time');
reset role; -- the expected figures, straight from the history
select inloop_test.ok((select string_agg(p->>'full_name', ', ' order by p->>'full_name')
    from jsonb_array_elements(current_setting('inloop_test.kpi')::jsonb -> 'people') p) = 'Arjun, Neel, Tara'
  and not exists (select 1 from jsonb_array_elements(current_setting('inloop_test.kpi')::jsonb -> 'people') p
    where p ?| array['review', 'decided', 'sent_back', 'flagged']),
  'the people named, with none of their review counts: those who sent her work back aren''t flagged, and counts never leave');
select inloop_test.ok((current_setting('inloop_test.kpi')::jsonb ->> 'reviews_baseline')::float8 is not distinct from (
    select case when count(*) >= 5 then percentile_cont(0.5) within group (order by x.sent_back::float8 / x.decided) end from (
      select count(*) filter (where e.kind <> 'reopened') as decided, count(*) filter (where e.kind <> 'approved') as sent_back
      from private.task_events e join public.tasks t on t.id = e.task_id
      where e.kind in ('approved', 'returned', 'reopened') and e.actor_id is not null and t.deleted_at is null
        and (e.created_at at time zone 'Asia/Kolkata')::date between inloop_test.today() - 29 and inloop_test.today()
      group by e.actor_id) x where x.decided >= 5),
  'the typical send-back rate: the median of everyone who decided 5 or more reviews in the period, given 5 or more of them');
select inloop_test.as_user('meera');
select inloop_test.kpi_keep('neel');
select inloop_test.ok(inloop_test.kpi_titles('given') = 'Audit notes, Bank reconciliation, Dock keys, Dock rota, Fixed assets, GST filing, Insurance renewals, '
    || 'Petty cash, Vendor statements'
  and (select string_agg(a->>'id', ',') from jsonb_array_elements(current_setting('inloop_test.kpi')::jsonb -> 'given') g,
      jsonb_array_elements(g->'assignees') a where g->>'title' = 'GST filing') = inloop_test.uid('tara')::text
  and inloop_test.kpi_line('given', inloop_test.kpi_task(2)) like 'due -6, given -14 by Neel, %| started Tara -13, due Neel -9 (-8 to -6): Client moved the meeting.%',
  'the tasks he gave others, with who has them and their history; the binned one too, as Tara worked on it');
select inloop_test.ok(inloop_test.kpi_titles('tasks') = 'Due in 2 days, Due tomorrow, Due yesterday, Ledger check'
  and current_setting('inloop_test.kpi')::jsonb -> 'time' = '[]',
  'his own assignments: Meera''s four open tasks from the checks above, and no time');

-- For design/kpi/kpi-check.ts: with psql -v kpi_dump=<file>, Meera's view of Tara and Neel goes there.
\if :{?kpi_dump}
\o :kpi_dump
\pset tuples_only on
\pset format unaligned
select jsonb_build_object('tara', public.person_kpis(inloop_test.uid('tara'), inloop_test.today() - 29, inloop_test.today()),
  'neel', public.person_kpis(inloop_test.uid('neel'), inloop_test.today() - 29, inloop_test.today()));
\pset format aligned
\pset tuples_only off
\o /dev/null
\endif

reset role;
\o

-- The team dashboard (Phase 5) -------------------------------------------------------------------------
-- A section of rls.sql, to go just before its "All checks passed": it uses rls.sql's helpers, people and
-- layers (0 Top, 1 Middle, 2 Team leads, 3 Lower by then).
-- Kiran, a new manager under Arjun, with Lata and Om below him: tasks D1–D13 make a team small enough
-- for exact numbers. Uma, Vijay, Yash, Xavier and Zoya decide reviews for the send-back flag (#25); that
-- history is written straight into the table, as the seed restamps it. Only these people and tasks are
-- counted exactly, so this also holds on a database with real people.

\o /dev/null
reset role;
set local request.jwt.claims = '';
insert into inloop_test.people values ('kiran', '00000000-0000-0000-0000-000000000011'),
  ('lata', '00000000-0000-0000-0000-000000000012'), ('om', '00000000-0000-0000-0000-000000000013'),
  ('uma', '00000000-0000-0000-0000-000000000014'), ('vijay', '00000000-0000-0000-0000-000000000015'),
  ('yash', '00000000-0000-0000-0000-000000000016'), ('xavier', '00000000-0000-0000-0000-000000000017'),
  ('zoya', '00000000-0000-0000-0000-000000000018');
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select id, name || '@inloop.test', jsonb_build_object('full_name', initcap(name)), now()
from inloop_test.people where name in ('kiran', 'lata', 'om', 'uma', 'vijay', 'yash', 'xavier', 'zoya');
create function inloop_test.dash(p_n int) returns uuid language sql immutable as $$
  select ('c0000000-0000-0000-0000-' || lpad(p_n::text, 12, '0'))::uuid $$;
-- The dashboard as the current person reads it; one runway card by task number (null: not on it); one
-- review flag by name (null: not flagged).
create function inloop_test.board() returns jsonb language sql stable as $$ select public.team_dashboard() $$;
create function inloop_test.card(p_n int) returns jsonb language sql stable as $$
  select r from jsonb_array_elements(public.team_dashboard()->'runway') r where r->>'id' = inloop_test.dash(p_n)::text $$;
create function inloop_test.flag(p_name text) returns jsonb language sql stable as $$
  select f from jsonb_array_elements(public.team_dashboard()->'review_flags') f
  where f->>'person_id' = inloop_test.uid(p_name)::text $$;
-- Every task on the current person's runway is one they can select themselves (run with their rights).
create function inloop_test.runway_seen() returns boolean language sql stable as $$
  select not exists (select 1 from jsonb_array_elements(public.team_dashboard()->'runway') r
    where not exists (select 1 from public.tasks t where t.id = (r->>'id')::uuid)) $$;
-- The typical send-back rate, worked out here too: the median rate of everyone who decided 5 or more
-- reviews (approved, returned) in the last 90 company days, a send-back being returned or reopened;
-- none unless 5 or more people did.
create function inloop_test.typical() returns float8 language sql stable as $$
  select case when count(*) >= 5 then percentile_cont(0.5) within group (order by x.rate) end from (
    select count(*) filter (where e.kind <> 'approved')::float8 / count(*) filter (where e.kind <> 'reopened') as rate
    from private.task_events e join public.tasks t on t.id = e.task_id
    where e.kind in ('approved', 'returned', 'reopened') and e.actor_id is not null and t.deleted_at is null
      and (e.created_at at time zone 'Asia/Kolkata')::date > inloop_test.today() - 90
    group by e.actor_id
    having count(*) filter (where e.kind <> 'reopened') >= 5) x $$;

select inloop_test.ok(not has_function_privilege('anon', 'public.team_dashboard()', 'execute')
  and has_function_privilege('authenticated', 'public.team_dashboard()', 'execute'),
  'visitors can read the dashboard, or signed-in people can''t ask for it');
select inloop_test.as_user('arjun');
select public.move_people(jsonb_build_array(inloop_test.move('kiran', 1, 'arjun'), inloop_test.move('lata', 3, 'kiran'),
  inloop_test.move('om', 3, 'kiran')));

-- Kiran's team at work
select inloop_test.as_user('kiran');
select public.create_task(inloop_test.dash(1), 'Overdue to do', '', 'medium', inloop_test.today() - 3, array[inloop_test.uid('lata')]);
select public.create_task(inloop_test.dash(2), 'Late in review', '', 'medium', inloop_test.today() - 2, array[inloop_test.uid('om')]);
select public.create_task(inloop_test.dash(3), 'Due today', '', 'medium', inloop_test.today(), array[inloop_test.uid('lata')]);
select public.create_task(inloop_test.dash(4), 'Due in 2 days', '', 'low', inloop_test.today() + 1, array[inloop_test.uid('om')]);
select public.create_task(inloop_test.dash(5), 'Due in a week', '', 'low', inloop_test.today() + 7, array[inloop_test.uid('lata')]);
select public.create_task(inloop_test.dash(6), 'Due later', '', 'low', inloop_test.today() + 8, array[inloop_test.uid('lata')]);
select public.create_task(inloop_test.dash(7), 'No due date', '', 'low', null, array[inloop_test.uid('lata')]);
select public.create_task(inloop_test.dash(8), 'Done this week', '', 'low', inloop_test.today(), array[inloop_test.uid('lata')]);
select public.create_task(inloop_test.dash(10), 'In the bin', '', 'low', inloop_test.today() - 1, array[inloop_test.uid('lata')]);
select public.create_task(inloop_test.dash(13), 'Also due today', '', 'high', inloop_test.today(), array[inloop_test.uid('om')]);
select public.extend_due_date(inloop_test.dash(4), inloop_test.today() + 2, 'Waiting on the auditor.');
select public.save_time(inloop_test.entry(90), inloop_test.dash(1), inloop_test.today(), 15); -- his own: not the team's
select inloop_test.as_user('lata');
update public.tasks set status = 'in_progress' where id = inloop_test.dash(3);
select public.save_time(inloop_test.entry(91), inloop_test.dash(3), inloop_test.today(), 30);
select public.save_time(inloop_test.entry(92), inloop_test.dash(10), inloop_test.today(), 40); -- its task goes in the bin
select public.send_message(inloop_test.msg(90), inloop_test.dash(1), 'Waiting on the bank statement.');
update public.tasks set status = 'done' where id = inloop_test.dash(8); -- for review
select inloop_test.as_user('om');
update public.tasks set status = 'done' where id = inloop_test.dash(2); -- for review, after its due date
select public.start_timer(inloop_test.dash(4)); -- on now, for a minute so far
select inloop_test.as_user('kiran');
update public.tasks set status = 'done' where id = inloop_test.dash(8); -- approved
select public.bin_task(inloop_test.dash(10));
select inloop_test.as_user('arjun');
select public.create_task(inloop_test.dash(11), 'Lata''s pay', '', 'high', inloop_test.today(), array[inloop_test.uid('lata')],
  p_private => true);
select public.create_task(inloop_test.dash(12), 'Due tomorrow, from Arjun', '', 'medium', inloop_test.today() + 1,
  array[inloop_test.uid('om')]);
select inloop_test.as_user('om');
select public.send_message(inloop_test.msg(91), inloop_test.dash(12), 'Sent the draft, all 14 pages.');
reset role; -- finished 8 days ago, and an hour of Lata's yesterday, straight into the tables
set local request.jwt.claims = '';
insert into public.tasks (id, title, created_by, status, completed_at)
values (inloop_test.dash(9), 'Done last week', inloop_test.uid('kiran'), 'done', now() - interval '8 days');
insert into public.task_assignees (task_id, user_id) values (inloop_test.dash(9), inloop_test.uid('lata'));
insert into public.time_entries (task_id, user_id, started_at, minutes)
values (inloop_test.dash(3), inloop_test.uid('lata'), (inloop_test.today() - 1)::timestamp at time zone 'Asia/Kolkata', 60);

-- Who may look
select inloop_test.as_user('lata');
select inloop_test.refused($$select public.team_dashboard()$$, 'an employee reads the dashboard',
  'The dashboard is for managers and Top Management.');
select inloop_test.as_user('ravi'); -- deactivated above
select inloop_test.refused($$select public.team_dashboard()$$, 'someone who has left reads the dashboard',
  'The dashboard is for managers and Top Management.');

-- Kiran's numbers, exactly. Open: D1 (3 days late), D2 (in review, 2 days late), D3 and D13 (today), D12
-- (Arjun's for Om, tomorrow), D4 (moved to in 2 days), D5 (in 7 days), D6 (in 8), D7 (no date). Done this
-- week: D8; D9 a week before. Not his: D10 (the bin) and D11 (private). Time today: Lata's 30 minutes,
-- Om's timer (a minute) and Kiran's own 15 (H099: his tasks count, so his time on them does); not Lata's
-- hour yesterday or the 40 on the binned task.
select inloop_test.as_user('kiran');
select inloop_test.ok(inloop_test.board()->'counts' = jsonb_build_object('overdue', 2, 'in_review', 1, 'finished_7d', 1,
    'minutes_today', 46, 'running_now', 1, 'open_no_due', 1, 'due_later', 1, 'columns', jsonb_build_array(2, 2, 1, 1, 1))
  and (inloop_test.board()->>'today')::date = inloop_test.today(),
  'a manager''s counts: overdue (in review too), in review, finished this week, the team''s time and their own today '
  || 'and timers on, no due date, due later and each runway column''s total; never the bin or a private task');
select inloop_test.ok((select array_agg(r->>'title' order by i) from jsonb_array_elements(inloop_test.board()->'runway')
    with ordinality x (r, i))
  = array['Overdue to do', 'Late in review', 'Also due today', 'Due today', 'Due tomorrow, from Arjun', 'Due in 2 days',
    'Due in a week'],
  'the runway: open work due within 7 days, overdue first, by date, then priority; nothing later, undated, done or binned');
select inloop_test.ok(inloop_test.card(11) is null and not exists (select 1 from public.tasks where id = inloop_test.dash(11)),
  'a private task of Top Management''s for someone below a manager isn''t on the manager''s runway');
select inloop_test.ok(inloop_test.runway_seen(), 'a manager''s runway holds a task they can''t select');
select inloop_test.ok(inloop_test.board()->'review_flags' = '[]', 'a manager sees flags for people outside their team');
reset role; -- still as Kiran for the dashboard; the history read straight from the table
select inloop_test.ok((select r->>'status' = 'in_review' and (r->>'due_date')::date = inloop_test.today() - 2
    and (r->>'handed_in_at')::timestamptz = (select max(created_at) from private.task_events
      where task_id = inloop_test.dash(2) and kind = 'submitted')
    and r->'last_event' = jsonb_build_object('kind', 'submitted', 'at', r->'handed_in_at', 'actor', 'Om', 'new_due', null)
    from inloop_test.card(2) r)
  and (select r->'handed_in_at' = 'null' from inloop_test.card(1) r),
  'work in review after its due date is on the runway with when it was handed in, by whom; open work has no hand-in');
select inloop_test.ok((select (r->>'first_due')::date = inloop_test.today() + 1 and (r->>'mine')::boolean
    and (r->'last_event') - 'at' = jsonb_build_object('kind', 'due', 'actor', 'Kiran', 'new_due', inloop_test.today() + 2)
    and r->'assignees' = jsonb_build_array(jsonb_build_object('id', inloop_test.uid('om'), 'full_name', 'Om',
      'avatar_path', null, 'acknowledged_at', null))
    and r->'created_by'->>'full_name' = 'Kiran'
    from inloop_test.card(4) r)
  and (select r->>'first_due' = r->>'due_date' and r->'last_event' = 'null' from inloop_test.card(5) r),
  'a moved deadline keeps its first due date and its move is the latest change, with who has it and their Got it; '
  || 'one never moved or changed has its own date and no change');
select inloop_test.ok((select (r->'last_message') - 'at' = '{"sender": "Lata", "body": "Waiting on the bank statement.", "voice": false}'
    from inloop_test.card(1) r)
  and (select (r->'last_message') - 'at' = '{"sender": "Om", "body": null, "voice": false}' and not (r->>'mine')::boolean
    from inloop_test.card(12) r)
  and position('14 pages' in inloop_test.board()::text) = 0,
  'the latest message: its text for the people on the task; anyone else learns only who wrote and when');
select inloop_test.as_user('arjun'); -- who gave D12, and Top Management
reset role;
select inloop_test.ok((select r->'last_message'->>'body' = 'Sent the draft, all 14 pages.' from inloop_test.card(12) r)
  and (select r->>'title' = 'Lata''s pay' from inloop_test.card(11) r),
  'the person who gave it reads the message, and Top Management''s runway has the private task');
-- The owner reads a card's latest chat line even on a task they are not on (the owner, 26 Oct): they
-- read every chat anyway (20261024110016_owner_powers.sql). D1 is Kiran's for Lata; Arjun is on neither.
select inloop_test.ok((select private.is_owner() from (select 1) x), 'Arjun is the owner in this fixture');
select inloop_test.ok((select r->'last_message'->>'body' = 'Waiting on the bank statement.' from inloop_test.card(1) r),
  'the owner doesn''t read a card''s latest chat line on a task they aren''t on');

-- Every runway holds only tasks its reader can select
select inloop_test.as_user('arjun');
select inloop_test.ok(inloop_test.runway_seen() and jsonb_array_length(inloop_test.board()->'runway') > 0,
  'Top Management''s runway holds a task they can''t select');
select inloop_test.as_user('meera');
select inloop_test.ok(inloop_test.runway_seen() and jsonb_array_length(inloop_test.board()->'runway') > 0,
  'a manager with a deep team: their runway holds a task they can''t select');
select inloop_test.as_user('neel');
select inloop_test.ok(inloop_test.runway_seen(), 'a team lead''s runway holds a task they can''t select');

-- The send-back flag (#25). Each reviewer's task for Aman and their decisions on it in the last weeks:
--   Uma     5 approved, 5 sent back, 1 reopened   10 reviews, 6 sent back (60%): flagged
--   Vijay   9 approved, 1 sent back                10%; and 5 sent back 100 days ago, 3 on a binned task: neither counts
--   Yash   16 approved, 4 sent back                20%, but fewer than 5 sent back
--   Xavier 20 approved, 5 sent back                20%: not twice the typical rate
--   Zoya    4 sent back                            100%, but fewer than 10 reviews (and under 5: not in the typical rate)
reset role;
set local request.jwt.claims = '';
insert into public.tasks (id, title, created_by)
select inloop_test.dash(v.n), 'Reviews ' || v.n, inloop_test.uid(v.name)
from (values (20, 'uma'), (21, 'vijay'), (22, 'yash'), (23, 'xavier'), (24, 'zoya'), (25, 'vijay')) v (n, name);
insert into public.task_assignees (task_id, user_id) select inloop_test.dash(n), inloop_test.uid('aman') from generate_series(20, 25) n;
update public.tasks set deleted_at = now() where id = inloop_test.dash(25);
insert into private.task_events (task_id, kind, actor_id, created_at)
select inloop_test.dash(v.n), v.kind, (select created_by from public.tasks where id = inloop_test.dash(v.n)), now() - v.ago * interval '1 day'
from (values (20, 'approved', 5, 3), (20, 'returned', 5, 3), (20, 'reopened', 1, 2), (21, 'approved', 9, 4), (21, 'returned', 1, 4),
  (21, 'returned', 5, 100), (25, 'returned', 3, 5), (22, 'approved', 16, 6), (22, 'returned', 4, 6), (23, 'approved', 20, 7),
  (23, 'returned', 5, 7), (24, 'returned', 4, 1)) v (n, kind, times, ago)
cross join generate_series(1, v.times);
select inloop_test.as_user('arjun');
reset role;
select inloop_test.ok((select f = jsonb_build_object('person_id', inloop_test.uid('uma'), 'sent_back_pct', 60,
    'typical_pct', round(100 * inloop_test.typical())) from inloop_test.flag('uma') f)
  and inloop_test.flag('vijay') is null and inloop_test.flag('yash') is null and inloop_test.flag('zoya') is null
  and (inloop_test.flag('xavier') is not null) = (0.2 >= 2 * inloop_test.typical()),
  'a reviewer is flagged with 10 or more reviews in 90 days, 5 or more sent back (reopens too) and twice the typical '
  || 'rate or more; older ones and the bin don''t count');
select inloop_test.ok((select (public.person_kpis(inloop_test.uid('uma'), inloop_test.today() - 89, inloop_test.today())
    ->>'reviews_baseline')::float8 = inloop_test.typical()),
  'the dashboard''s typical rate is the KPI page''s reviews_baseline for the same 90 days');
-- On Aman's KPI page (given these tasks long ago, so every decision above came after), the reviewers
-- who sent his work back show only whether they are flagged, never their counts.
update public.task_assignees set created_at = now() - interval '120 days'
where user_id = inloop_test.uid('aman') and task_id in (select inloop_test.dash(n) from generate_series(20, 24) n);
select inloop_test.ok((select bool_and(case p->>'id'
      when inloop_test.uid('uma')::text then p->'flagged' = 'true'::jsonb
      when inloop_test.uid('xavier')::text then (p ? 'flagged') = (0.2 >= 2 * inloop_test.typical())
      else not (p ? 'flagged') end
    and not (p ?| array['review', 'decided', 'sent_back']))
    and bool_or(p->>'id' = inloop_test.uid('uma')::text)
  from jsonb_array_elements(public.person_kpis(inloop_test.uid('aman'), inloop_test.today() - 89, inloop_test.today())->'people') p),
  'the KPI page learns only that Uma is flagged, and no reviewer''s counts');
select inloop_test.as_user('kiran');
select inloop_test.ok(inloop_test.flag('uma') is null, 'a manager sees the flag of someone outside their team');

-- The security review of 24 Oct (with 20261024082022_qa_fixes_1.sql) --------------------------------------
-- Lata, below Kiran, decides 11 reviews on a task she gave Aman, 7 of them sent back, finished and then
-- binned (its work keeps it in the numbers; Kiran can't see it in the bin: a manager sees the work their
-- people give out, 20261029120000_team_gives.sql, but not their bin), and sends Om's work back once on a
-- task Kiran can see; Kiran approves 6 for Lata, so the typical rate stays at 20% (a reviewer above it
-- would move the median up). Yash decides 10 on a task for Aman 300 days ago, the only reviews that day.
reset role;
set local request.jwt.claims = '';
insert into public.tasks (id, title, created_by)
select inloop_test.dash(v.n), v.title, inloop_test.uid(v.name)
from (values (40, 'Lata for Aman', 'lata'), (41, 'Lata for Om', 'lata'), (42, 'Long ago', 'yash'), (43, 'Kiran for Lata', 'kiran')) v (n, title, name);
insert into public.task_assignees (task_id, user_id)
values (inloop_test.dash(40), inloop_test.uid('aman')), (inloop_test.dash(41), inloop_test.uid('om')),
  (inloop_test.dash(42), inloop_test.uid('aman')), (inloop_test.dash(43), inloop_test.uid('lata'));
update public.task_assignees set created_at = now() - interval '301 days'
where task_id in (select inloop_test.dash(n) from generate_series(40, 43) n);
update public.tasks set status = 'done', completed_at = now() - interval '3 days', deleted_at = now() - interval '1 day'
where id = inloop_test.dash(40);
insert into private.task_events (task_id, kind, actor_id, created_at)
select inloop_test.dash(v.n), v.kind, (select created_by from public.tasks where id = inloop_test.dash(v.n)), now() - v.ago * interval '1 day'
from (values (40, 'approved', 4, 3), (40, 'returned', 7, 3), (41, 'returned', 1, 1), (42, 'approved', 6, 300),
  (42, 'returned', 4, 300), (43, 'approved', 6, 2)) v (n, kind, times, ago)
cross join generate_series(1, v.times);

select inloop_test.as_user('arjun');
select inloop_test.ok(public.person_kpis(inloop_test.uid('aman'), inloop_test.today() - 300, inloop_test.today() - 300)
    -> 'reviews_baseline' = 'null',
  'a typical send-back rate from fewer than 5 reviewers, which would be one person''s own');
select inloop_test.ok(inloop_test.flag('lata') is not null
    and (select p->'flagged' = 'true' from jsonb_array_elements(public.person_kpis(inloop_test.uid('om'), inloop_test.today() - 89,
      inloop_test.today())->'people') p where p->>'id' = inloop_test.uid('lata')::text),
  'Top Management, who can see all her reviews, doesn''t see Lata flagged on the dashboard or on Om''s KPI page');
select inloop_test.as_user('kiran');
select inloop_test.ok(not exists (select 1 from public.tasks where id = inloop_test.dash(40))
    and exists (select 1 from public.tasks where id = inloop_test.dash(41))
    and inloop_test.flag('lata') is null
    and (select not (p ? 'flagged') from jsonb_array_elements(public.person_kpis(inloop_test.uid('om'), inloop_test.today() - 89,
      inloop_test.today())->'people') p where p->>'id' = inloop_test.uid('lata')::text),
  'a flag rests on reviews the reader can''t see: Kiran sees one of Lata''s, on the dashboard or Om''s KPI page');

-- A voice note is one only for the people on the task
select inloop_test.as_user('om');
select public.send_message(inloop_test.msg(92), inloop_test.dash(12), '', p_files => jsonb_build_array(jsonb_build_object(
  'file_name', 'Voice note.webm', 'file_path', inloop_test.dash(12) || '/m92/voice.webm', 'mime_type', 'audio/webm;codecs=opus',
  'size', 48000, 'duration_ms', 42000)));
select inloop_test.as_user('kiran');
select inloop_test.ok((select (r->'last_message') - 'at' = '{"sender": "Om", "body": null, "voice": false}' from inloop_test.card(12) r),
  'someone not on the task learns the latest message is a voice note');
select inloop_test.as_user('arjun');
select inloop_test.ok((select (r->'last_message'->>'voice')::boolean from inloop_test.card(12) r),
  'the person who gave it isn''t told the latest message is a voice note');

-- Dates the 9 AM reminders and the app can't work with
select inloop_test.as_user('kiran');
select inloop_test.refused(format($$select public.create_task(%L, 'Never due', '', 'low', %L::date, array[%L]::uuid[])$$,
    inloop_test.dash(50), d, inloop_test.uid('lata')),
  'a task due ' || d, 'new row for relation "tasks" violates check constraint "tasks_dates_sane"')
from unnest(array['infinity', '-infinity', '0044-03-15 BC', '0268-01-01']) d;
select inloop_test.refused(format($$select public.create_task(%L, 'Old start', '', 'low', %L::date, array[%L]::uuid[], p_start_date => '0268-01-01')$$,
    inloop_test.dash(50), inloop_test.today(), inloop_test.uid('lata')),
  'a task starting in the year 268', 'new row for relation "tasks" violates check constraint "tasks_dates_sane"');
select inloop_test.refused(format($$update public.tasks set due_date = '-infinity' where id = %L$$, inloop_test.dash(5)),
  'a due date moved to -infinity', 'new row for relation "tasks" violates check constraint "tasks_dates_sane"');
select inloop_test.refused(format($$select public.save_checklist_item(%L, %L, 'Never', '', null, 'infinity')$$,
    inloop_test.item(90), inloop_test.dash(3)),
  'a checklist item due infinity', 'new row for relation "checklist_items" violates check constraint "checklist_items_due_sane"');
select inloop_test.refused(format($$select public.set_away(%L, 'infinity')$$, inloop_test.uid('lata')),
  'leave until infinity', 'new row for relation "profiles" violates check constraint "profiles_away_sane"');

-- Critical, the fourth priority (owner, 24 Oct 2026). A Critical task can be created, read back in
-- the list, and edited -- its other fields as well as its priority, because the app's own whitelist is
-- checked against the row it merges the change onto, so with Critical missing from that list every
-- later edit of the task would be refused. Anything outside the four is still refused by the
-- constraint; the functions do no checking of their own.
-- Where Critical sits in the deadline runway's order belongs with team_dashboard, which is being
-- rewritten separately: its CASE still ranks anything but high/medium last, so a Critical card is the
-- first cut from a column of more than 40. Add that check with the rewrite.
select inloop_test.as_user('kiran');
-- No due date, so this one stays off the deadline runway and leaves its column counts alone.
select public.create_task(inloop_test.dash(60), 'GST return', '', 'critical', null, array[inloop_test.uid('lata')]);
select inloop_test.ok((select priority from public.task_list() where id = inloop_test.dash(60)) = 'critical',
  'a Critical task is created and read back as Critical');
select inloop_test.as_user('lata');
select inloop_test.ok((select priority from public.task_list() where id = inloop_test.dash(60)) = 'critical',
  'the person it was given to sees it as Critical');
select inloop_test.as_user('kiran');
select public.update_task(inloop_test.dash(60), 'GST return - Sep', '', 'critical', null, null,
  array['Urgent'], false, array[inloop_test.uid('lata')]);
select inloop_test.ok((select title = 'GST return - Sep' and priority = 'critical' from public.tasks where id = inloop_test.dash(60)),
  'the title of a Critical task is edited and it stays Critical');
select public.update_task(inloop_test.dash(60), 'GST return - Sep', '', 'high', null, null,
  array['Urgent'], false, array[inloop_test.uid('lata')]);
select inloop_test.ok((select priority from public.tasks where id = inloop_test.dash(60)) = 'high',
  'a Critical task can be moved back down');
select inloop_test.refused(format($$select public.create_task(%L, 'Urgent', '', 'urgent', null, array[%L]::uuid[])$$,
    inloop_test.dash(61), inloop_test.uid('lata')),
  'a priority that isn''t one of the four', 'new row for relation "tasks" violates check constraint "tasks_priority_check"');
select inloop_test.refused(format($$update public.tasks set priority = 'blocker' where id = %L$$, inloop_test.dash(60)),
  'a priority moved to one that isn''t one of the four', 'new row for relation "tasks" violates check constraint "tasks_priority_check"');

-- The person who gave a task doesn't hand it in; the assignee's Done still goes for review
select public.create_task(inloop_test.dash(52), 'Hand-in', '', 'low', null, array[inloop_test.uid('lata')]);
select public.create_task(inloop_test.dash(53), 'His own', '', 'low', null, array[inloop_test.uid('kiran')]);
select inloop_test.refused(format($$update public.tasks set status = 'in_review' where id = %L$$, inloop_test.dash(n)),
  'the person who gave a task sends it for review', 'You gave this task, so mark it Done when it''s finished.')
from unnest(array[52, 53]) n;
select inloop_test.as_user('lata');
update public.tasks set status = 'done' where id = inloop_test.dash(52);
select inloop_test.ok((select status from public.tasks where id = inloop_test.dash(52)) = 'in_review',
  'an assignee''s Done doesn''t go for review');

-- A reason of spaces, line breaks or invisible characters is no reason
select inloop_test.as_user('kiran');
select inloop_test.refused(format($$select public.reopen_task(%L, %L)$$, inloop_test.dash(52), U&'\200B \000A\00A0'),
  'sending work back with an invisible reason', 'Say what needs fixing.');
select inloop_test.refused(format($$select public.extend_due_date(%L, %L, %L)$$, inloop_test.dash(5), inloop_test.today() + 9,
    U&'\2003\FEFF\0009'),
  'extending with an invisible reason', 'Say why it needs more time.');
select public.reopen_task(inloop_test.dash(52), U&'\200B Check the totals.\000A');
select inloop_test.ok((select body from public.messages where task_id = inloop_test.dash(52) and kind = 'text') = 'Check the totals.',
  'a reason isn''t kept without the blank around it');

-- A pile in one runway column doesn't crowd the others off
select public.create_task(inloop_test.dash(100 + g), 'Flood ' || g, '', 'low', inloop_test.today() - 1, array[inloop_test.uid('lata')])
from generate_series(1, 45) g;
select inloop_test.ok((select count(*) from jsonb_array_elements(inloop_test.board()->'runway') r
    where (r->>'due_date')::date < inloop_test.today()) = 40
  and inloop_test.board()->'counts'->'columns' = '[47, 2, 1, 1, 1]'
  and inloop_test.card(1) is not null and inloop_test.card(13) is not null and inloop_test.card(5) is not null,
  'a pile of overdue work pushes the other days off the runway, or a column holds more than 40 cards or the wrong total');

-- The 9 AM reminders still run
reset role;
set local request.jwt.claims = '';
select private.send_due_reminders();

-- Chat lines and bell rows that say what happened (QA trial of 24 Oct: T23, T31, K-S4, K-S5) -----------
-- W1, Meera's for Priya and Neel: handed in, taken back, sent back, approved and reopened, then Meera
-- puts herself on it and takes herself and Neel off it; she can't ask for an update while it waits for
-- her review. W2, Meera's for Priya: Priya's chat row after a change of status, then after a message.

reset role;
create function inloop_test.wording(p_n int) returns uuid language sql immutable as $$
  select ('f7000000-0000-0000-0000-' || lpad(p_n::text, 12, '0'))::uuid $$;
-- A task's activity lines as '{first name} {line}', sorted: in this file they all share one timestamp.
create function inloop_test.wording_lines(p_task uuid) returns text[] language sql stable as $$
  select coalesce(array_agg(l order by l collate "C"), '{}') from (
    select split_part(p.full_name, ' ', 1) || ' ' || m.body as l
    from public.messages m join public.profiles p on p.id = m.sender_id
    where m.task_id = p_task and m.kind = 'activity') x $$;

select inloop_test.as_user('meera');
select public.create_task(inloop_test.wording(1), 'Axis bank recon', '', 'medium', null,
  array[inloop_test.uid('priya'), inloop_test.uid('neel')]);
select inloop_test.as_user('priya');
update public.tasks set status = 'done' where id = inloop_test.wording(1); -- goes for review
select inloop_test.as_user('meera');
select inloop_test.refused($$select public.ask_for_update(inloop_test.wording(1))$$,
  'the person who gave a task asks for an update on work waiting for their own review',
  'This task is waiting for your review. Approve it or reopen it.');
select inloop_test.as_user('priya');
update public.tasks set status = 'in_progress' where id = inloop_test.wording(1); -- takes it back
update public.tasks set status = 'done' where id = inloop_test.wording(1);
select inloop_test.as_user('meera');
select public.reopen_task(inloop_test.wording(1), 'Add the entries without narration.'); -- sends it back
select inloop_test.as_user('priya');
update public.tasks set status = 'done' where id = inloop_test.wording(1);
select inloop_test.as_user('meera');
update public.tasks set status = 'done' where id = inloop_test.wording(1); -- approves it
select public.reopen_task(inloop_test.wording(1), 'One total is off.'); -- reopens it
select public.ask_for_update(inloop_test.wording(1)); -- being worked on again: she may ask
reset role; -- given yesterday, so people put on it now get a line
update public.tasks set created_at = created_at - interval '1 day' where id = inloop_test.wording(1);
select inloop_test.as_user('meera');
select public.update_task(inloop_test.wording(1), 'Axis bank recon', '', 'medium', null, null, '{}', false,
  array[inloop_test.uid('priya'), inloop_test.uid('neel'), inloop_test.uid('meera')]);
select public.update_task(inloop_test.wording(1), 'Axis bank recon', '', 'medium', null, null, '{}', false,
  array[inloop_test.uid('priya')]);
select inloop_test.ok(inloop_test.wording_lines(inloop_test.wording(1)) = array['Meera approved this task',
    'Meera asked for an update', 'Meera joined this task', 'Meera left this task', 'Meera removed Neel',
    'Meera reopened this task', 'Meera sent this back', 'Priya sent this for review', 'Priya sent this for review',
    'Priya sent this for review', 'Priya took this back from review'],
  'the chat says who took work back from review, who sent it back or reopened it, and who put themselves on it or took themselves off');

select public.create_task(inloop_test.wording(2), 'Cheque register', '', 'low', null, array[inloop_test.uid('priya')]);
reset role; -- her "assigned" row a minute ago, so her chat row isn't behind it
update public.notifications set created_at = created_at - interval '1 minute' where task_id = inloop_test.wording(2);
select inloop_test.as_user('meera');
update public.tasks set status = 'in_progress' where id = inloop_test.wording(2);
select inloop_test.as_user('priya');
select inloop_test.ok((select (r->>'activity')::boolean and r->>'preview' = 'Meera changed the status to In progress'
  from inloop_test.bell_row(inloop_test.wording(2), 'message') r), 'the bell knows a chat row''s newest line is a change, not a message');
reset role;
select inloop_test.ok((select (public.push_target(n.id)->>'activity')::boolean from public.notifications n
    where n.user_id = inloop_test.uid('priya') and n.task_id = inloop_test.wording(2) and n.kind = 'message'),
  'so does the pop-up');
select inloop_test.as_user('meera');
select public.send_message(gen_random_uuid(), inloop_test.wording(2), 'Use the new format.');
select inloop_test.as_user('priya');
select inloop_test.ok((select not (r->>'activity')::boolean and (r->>'count')::int = 2
  from inloop_test.bell_row(inloop_test.wording(2), 'message') r), 'a message after the change makes it a message again');
reset role;
select inloop_test.ok((select not (public.push_target(n.id)->>'activity')::boolean from public.notifications n
    where n.user_id = inloop_test.uid('priya') and n.task_id = inloop_test.wording(2) and n.kind = 'message'),
  'in the pop-up too');

-- The owner's powers (with 20261024110016_owner_powers.sql) ------------------------------------------
-- Arjun is the owner, Nina Top Management. Tasks, by number: 1 Meera → Priya · 2 Nina → Meera, private ·
-- 3 Meera → Priya, in the bin. Arjun is on none of them.
reset role;
set local request.jwt.claims = '';
create function inloop_test.own(p_n int) returns uuid language sql immutable as $$
  select ('f0000000-0000-0000-0000-' || lpad(p_n::text, 12, '0'))::uuid $$;
-- One message of those tasks as the current person's task_thread shows it, or null.
create function inloop_test.said(p_task int, p_msg int) returns jsonb language sql stable as $$
  select m from jsonb_array_elements(public.task_thread(inloop_test.own(p_task))->'messages') m
  where m->>'id' = inloop_test.msg(p_msg)::text $$;
-- A stored file in the attachments bucket, by task and name, as the current person sees it (null: they can't).
create function inloop_test.object(p_task int, p_name text) returns uuid language sql stable as $$
  select id from storage.objects where bucket_id = 'attachments' and name = inloop_test.own(p_task) || '/x/' || p_name $$;
select inloop_test.ok((select is_owner and role = 'top_management' from public.profiles where id = inloop_test.uid('arjun'))
  and (select not is_owner and role = 'top_management' and deactivated_at is null from public.profiles where id = inloop_test.uid('nina'))
  and (select role = 'manager' and deactivated_at is null from public.profiles where id = inloop_test.uid('meera'))
  and (select manager_id = inloop_test.uid('meera') and deactivated_at is null from public.profiles where id = inloop_test.uid('priya')),
  'the people these checks need are in place');
select inloop_test.ok(not has_function_privilege('anon', 'private.is_owner()', 'execute'), 'visitors ask who the owner is');

select inloop_test.as_user('meera');
select public.create_task(inloop_test.own(1), 'Bank reconciliation', '', 'medium', inloop_test.today() + 5, array[inloop_test.uid('priya')]);
select public.create_task(inloop_test.own(3), 'Old draft', '', 'low', null, array[inloop_test.uid('priya')]);
select public.bin_task(inloop_test.own(3));
select inloop_test.as_user('nina');
select public.create_task(inloop_test.own(2), 'Board pack', '', 'high', null, array[inloop_test.uid('meera')], p_private => true);
select inloop_test.as_user('priya');
insert into storage.objects (bucket_id, name, owner_id)
values ('attachments', inloop_test.own(1) || '/x/statement.pdf', inloop_test.uid('priya')::text);
select public.mark_task_read(inloop_test.own(1));
select public.send_message(inloop_test.msg(201), inloop_test.own(1), 'Statement attached.', p_files => jsonb_build_array(
  jsonb_build_object('file_name', 'statement.pdf', 'file_path', inloop_test.own(1) || '/x/statement.pdf',
    'mime_type', 'application/pdf', 'size', 1000)));
select inloop_test.as_user('meera');
select public.send_message(inloop_test.msg(202), inloop_test.own(2), 'Numbers by Friday.');
select public.mark_task_read(inloop_test.own(1));

-- 1. Every task, private ones and the bin included
select inloop_test.as_user('arjun');
select inloop_test.ok((select count(*) from public.tasks where id in (inloop_test.own(1), inloop_test.own(2), inloop_test.own(3))) = 3
  and exists (select 1 from public.task_list(true) where id = inloop_test.own(3))
  and exists (select 1 from public.task_list() where id = inloop_test.own(2)),
  'the owner sees a task they''re not on, a private one and one in the bin');

-- 2. Every chat, read and written as if on the task
select inloop_test.ok((select m->>'body' = 'Statement attached.' and jsonb_array_length(m->'attachments') = 1
    from inloop_test.said(1, 201) m)
  and (select count(*) from public.attachments where task_id = inloop_test.own(1)) = 1
  and inloop_test.object(1, 'statement.pdf') is not null
  and jsonb_array_length(public.task_thread(inloop_test.own(2))->'messages') = 1
  and (select (latest->>'body') = 'Statement attached.' from public.task_list() where id = inloop_test.own(1)),
  'the owner reads the chat, its files and their stored objects, a private task''s chat too, and the card''s latest line');
select inloop_test.ok((public.task_thread(inloop_test.own(1))->>'my_read_at') is not null
  and (public.task_thread(inloop_test.own(1))->>'others_read_at') is not null,
  'off the task, the owner''s chat opens at the end and shows that everyone on it has read it');
select public.mark_task_read(inloop_test.own(1));
insert into storage.objects (bucket_id, name, owner_id)
values ('attachments', inloop_test.own(1) || '/x/voice.webm', inloop_test.uid('arjun')::text);
select public.send_message(inloop_test.msg(203), inloop_test.own(1), 'Good. @Meera please check it.', inloop_test.msg(201),
  array[inloop_test.uid('meera')], jsonb_build_array(jsonb_build_object('file_name', 'Voice note.webm',
    'file_path', inloop_test.own(1) || '/x/voice.webm', 'mime_type', 'audio/webm', 'size', 4000, 'duration_ms', 3000)));
select public.send_message(inloop_test.msg(204), inloop_test.own(2), 'Seen, thanks.');
select inloop_test.ok((select m->'reply_to'->>'id' = inloop_test.msg(201)::text and (m->'attachments'->0->>'duration_ms')::int = 3000
    from inloop_test.said(1, 203) m)
  and inloop_test.said(2, 204)->>'body' = 'Seen, thanks.',
  'the owner replies with a voice note, and writes in a private task''s chat');
select public.edit_message(inloop_test.msg(203), 'Good. @Meera please check the totals.');
select inloop_test.ok((select body from public.messages where id = inloop_test.msg(203)) = 'Good. @Meera please check the totals.',
  'the owner edits their own message');
reset role;
select inloop_test.ok(exists (select 1 from public.notifications where user_id = inloop_test.uid('meera') and task_id = inloop_test.own(1)
    and kind = 'mention' and message_id = inloop_test.msg(203)),
  'the owner''s @ reaches the person on the task');
select inloop_test.as_user('arjun');
select public.save_checklist_item(inloop_test.item(201), inloop_test.own(1), 'Match the totals', p_person => inloop_test.uid('priya'));
select public.save_checklist_item(inloop_test.item(202), inloop_test.own(1), 'File it');
select public.save_checklist_item(inloop_test.item(201), inloop_test.own(1), 'Match the totals to the ledger', p_person => inloop_test.uid('priya'));
select public.tick_checklist_item(inloop_test.item(201), true);
select public.tick_checklist_item(inloop_test.item(202), true);
select public.tick_checklist_item(inloop_test.item(202), false);
select public.delete_checklist_item(inloop_test.item(202));
select inloop_test.ok((select jsonb_array_length(checklist) = 1 and checklist->0->>'title' = 'Match the totals to the ledger'
    and checklist->0->'done' = 'true' and checklist->0->'assignee'->>'id' = inloop_test.uid('priya')::text
    from public.task_list() where id = inloop_test.own(1)),
  'the owner adds, changes, ticks, unticks and removes checklist items, and reads the checklist');
select inloop_test.refused(format($$select public.save_checklist_item(%L, %L, 'Mine', p_person => %L)$$, inloop_test.item(203),
    inloop_test.own(1), inloop_test.uid('arjun')),
  'the owner gives a checklist item to themselves on a task they''re not on', 'Choose someone on this task.');
select inloop_test.as_user('priya');
select inloop_test.ok((select done_at is not null from public.checklist_items where id = inloop_test.item(201))
  and inloop_test.said(1, 203)->>'body' = 'Good. @Meera please check the totals.',
  'the people on the task see the owner''s checklist changes and message');
select inloop_test.as_user('arjun');
select inloop_test.ok(public.delete_message(inloop_test.msg(203)) = array[inloop_test.own(1) || '/x/voice.webm'],
  'the owner deletes their own message, and its stored file is handed back to remove');

-- "Seen" and the bell: only the people on the task
reset role;
select inloop_test.ok(not exists (select 1 from public.task_reads where user_id = inloop_test.uid('arjun')
    and task_id in (inloop_test.own(1), inloop_test.own(2)))
  and not exists (select 1 from public.notifications where user_id = inloop_test.uid('arjun')
    and task_id in (inloop_test.own(1), inloop_test.own(2), inloop_test.own(3)))
  and exists (select 1 from public.notifications where user_id = inloop_test.uid('meera') and task_id = inloop_test.own(1)
    and kind = 'message' and actor_id = inloop_test.uid('arjun'))
  and exists (select 1 from public.notifications where user_id = inloop_test.uid('priya') and task_id = inloop_test.own(1)
    and kind = 'message' and actor_id = inloop_test.uid('arjun'))
  and exists (select 1 from public.notifications where user_id = inloop_test.uid('meera') and task_id = inloop_test.own(2)
    and kind = 'message' and actor_id = inloop_test.uid('arjun')),
  'the owner''s reading leaves no read, and the bell tells only the people on the task, the owner''s messages included');
select inloop_test.as_user('meera');
select inloop_test.ok((public.task_thread(inloop_test.own(1))->>'others_read_at') is not null,
  '"Seen" waits for the owner, who isn''t on the task');

-- 3. Anyone active, other Top Management included
select inloop_test.as_user('arjun');
select inloop_test.ok((select bool_or(full_name = 'Nina') and bool_or(full_name = 'Meera') and bool_or(full_name = 'Arjun')
    from public.assignable_people()),
  'the owner''s assign list has Top Management in it');
select public.create_task(inloop_test.own(4), 'Investor call', '', 'high', null, array[inloop_test.uid('nina'), inloop_test.uid('arjun')]);
select public.create_task(inloop_test.own(5), 'Audit prep', '', 'medium', null, array[inloop_test.uid('priya')]);
select public.update_task(inloop_test.own(5), 'Audit prep', '', 'medium', null, null, '{}', false,
  array[inloop_test.uid('priya'), inloop_test.uid('nina')]);
select public.create_task(inloop_test.own(6), 'Year end', '', 'medium', null, array[inloop_test.uid('meera')]);
select public.send_message(inloop_test.msg(205), inloop_test.own(6), '@Nina join us', p_mentions => array[inloop_test.uid('nina')],
  p_add => array[inloop_test.uid('nina')]);
reset role;
select inloop_test.ok((select count(*) from public.task_assignees where user_id = inloop_test.uid('nina')
    and task_id in (inloop_test.own(4), inloop_test.own(5), inloop_test.own(6))) = 3
  and exists (select 1 from public.notifications where user_id = inloop_test.uid('nina') and task_id = inloop_test.own(4) and kind = 'assigned'),
  'the owner gives work to another Top manager in New task, an edit and @ adding, and they hear it');

-- What must not change -------------------------------------------------------------------------------
-- Another Top manager, off the task, still sees the task but not its chat, files or checklist
select inloop_test.as_user('nina');
select inloop_test.ok(exists (select 1 from public.tasks where id = inloop_test.own(1))
  and public.task_thread(inloop_test.own(1))->'messages' = '[]'
  and not exists (select 1 from public.messages where task_id = inloop_test.own(1))
  and not exists (select 1 from public.attachments where task_id = inloop_test.own(1))
  and inloop_test.object(1, 'statement.pdf') is null
  and not exists (select 1 from public.checklist_items where task_id = inloop_test.own(1))
  and (select checklist = '[]' and latest is null from public.task_list() where id = inloop_test.own(1)),
  'another Top manager reads the chat, files or checklist of a task they''re not on');
select inloop_test.refused(format($$select public.send_message(%L, %L, 'Hello')$$, inloop_test.msg(206), inloop_test.own(1)),
  'another Top manager writes in a chat they''re not on', 'You’re not on this task any more.');
select inloop_test.refused(format($$insert into storage.objects (bucket_id, name, owner_id) values ('attachments', %L, %L)$$,
    inloop_test.own(1) || '/x/nina.pdf', inloop_test.uid('nina')),
  'another Top manager stores a file in a task they''re not on');
select inloop_test.refused(format($$select public.save_checklist_item(%L, %L, 'Hers')$$, inloop_test.item(204), inloop_test.own(1)),
  'another Top manager adds to a checklist they''re not on', 'Only the people on this task can change its checklist.');
select inloop_test.refused(format($$select public.tick_checklist_item(%L, false)$$, inloop_test.item(201)),
  'another Top manager ticks a checklist they''re not on', 'Only the people on this task can change its checklist.');
select inloop_test.ok(exists (select 1 from public.assignable_people() where id = inloop_test.uid('arjun')),
  'another Top manager''s assign list has other Top Management in it, the owner included');

-- The owner, off the task, doesn't change it: its details, status, dates, people, time, or the bin
select inloop_test.as_user('arjun');
update public.tasks set title = 'Renamed', status = 'in_progress', due_date = due_date - 1 where id = inloop_test.own(1);
select inloop_test.ok((select (title, status, due_date) = ('Bank reconciliation', 'todo', inloop_test.today() + 5)
    from public.tasks where id = inloop_test.own(1)),
  'the owner changes the details or status of someone else''s task straight in the table');
select inloop_test.refused(format($$select public.update_task(%L, 'Renamed', '', 'medium', null, null, '{}', false, array[%L]::uuid[])$$,
    inloop_test.own(1), inloop_test.uid('priya')),
  'the owner edits someone else''s task', 'Only the person who created this task can change it.');
select inloop_test.refused(format($$select public.extend_due_date(%L, %L, 'More time')$$, inloop_test.own(1), inloop_test.today() + 9),
  'the owner extends someone else''s task', 'Only the person who gave this task can move its due date.');
-- (The bin is the exception since 30 Oct: the owner deletes anyone's task, 20261030110000_owner_bins.sql.)
select inloop_test.refused(format($$select public.start_timer(%L)$$, inloop_test.own(1)),
  'the owner logs time on someone else''s task', 'Only the people on this task can log time on it.');
select inloop_test.refused(format($$select public.send_message(%L, %L, 'Join', p_add => array[%L]::uuid[])$$, inloop_test.msg(207),
    inloop_test.own(1), inloop_test.uid('nina')),
  'the owner adds people to someone else''s task', 'Only the person who created this task can add people to it.');
select inloop_test.refused(format($$insert into public.task_assignees (task_id, user_id) values (%L, %L)$$, inloop_test.own(1),
    inloop_test.uid('nina')),
  'the owner adds people to someone else''s task straight in the table');
select inloop_test.as_user('priya');
update public.tasks set status = 'done' where id = inloop_test.own(1);
select inloop_test.as_user('arjun');
select inloop_test.refused(format($$select public.reopen_task(%L, 'Redo it')$$, inloop_test.own(1)),
  'the owner sends back someone else''s task', 'Only the person who created this task can reopen it.');
reset role;
select inloop_test.ok((select status from public.tasks where id = inloop_test.own(1)) = 'in_review'
  and not exists (select 1 from public.notifications where user_id = inloop_test.uid('arjun') and task_id = inloop_test.own(1))
  and exists (select 1 from public.notifications where user_id = inloop_test.uid('meera') and task_id = inloop_test.own(1) and kind = 'review'),
  'a hand-in goes to the person who gave the task, and the owner hears nothing of it');

-- Four QA fixes (docs/qa/BUGS.md, 26 Oct 2026) ------------------------------------------------------
-- H010 the person who asked for an update reads the answer (20261026120000_update_asker_reads_chat.sql),
-- H015 a handover is told to the person it was taken from, and H016 a day holds 24 hours
-- (20261026120100_handover_day_timer.sql). Nina is Top Management and not the owner, so she sees every
-- task without being on any; Meera manages Priya.
-- Tasks, by number: 1 Meera → Priya (the update is asked about it) · 2 Meera → Priya, then Meera
-- (the handover) · 3 Meera → Meera + Priya (leaving a task yourself) · 4 and 5 Nina → herself (the
-- day's hours).
reset role;
set local request.jwt.claims = '';
create function inloop_test.qa(p_n int) returns uuid language sql immutable as $$
  select ('fa000000-0000-0000-0000-' || lpad(p_n::text, 12, '0'))::uuid $$;

select inloop_test.as_user('meera');
select public.create_task(inloop_test.qa(1), 'GST filing', '', 'medium', inloop_test.today() + 3, array[inloop_test.uid('priya')]);
select public.create_task(inloop_test.qa(2), 'Vendor payment', '', 'medium', inloop_test.today() + 3, array[inloop_test.uid('priya')]);
select public.create_task(inloop_test.qa(3), 'Bank letter', '', 'low', null,
  array[inloop_test.uid('meera'), inloop_test.uid('priya')]);

-- H010: asking for an update opens that chat, and nothing else -------------------------------------
select inloop_test.as_user('priya');
insert into storage.objects (bucket_id, name, owner_id)
values ('attachments', inloop_test.qa(1) || '/x/challan.pdf', inloop_test.uid('priya')::text);
select public.send_message(inloop_test.msg(301), inloop_test.qa(1), 'Filed, challan attached.', p_files => jsonb_build_array(
  jsonb_build_object('file_name', 'challan.pdf', 'file_path', inloop_test.qa(1) || '/x/challan.pdf',
    'mime_type', 'application/pdf', 'size', 1000)));
select inloop_test.as_user('nina');
select inloop_test.ok(public.task_thread(inloop_test.qa(1))->'messages' = '[]'
  and not exists (select 1 from public.messages where task_id = inloop_test.qa(1))
  and not exists (select 1 from public.attachments where task_id = inloop_test.qa(1))
  and not exists (select 1 from storage.objects where name = inloop_test.qa(1) || '/x/challan.pdf')
  and not private.asked_for_update(inloop_test.qa(1)),
  'someone who has asked for nothing reads a chat they aren''t on');
select public.ask_for_update(inloop_test.qa(1));
select inloop_test.ok((select m->>'body' = 'Filed, challan attached.' and jsonb_array_length(m->'attachments') = 1
    from jsonb_array_elements(public.task_thread(inloop_test.qa(1))->'messages') m
    where m->>'id' = inloop_test.msg(301)::text)
  and (select count(*) from public.attachments where task_id = inloop_test.qa(1)) = 1
  and exists (select 1 from storage.objects where name = inloop_test.qa(1) || '/x/challan.pdf')
  and (public.task_thread(inloop_test.qa(1))->>'my_read_at') is not null,
  'the person who asked for an update can''t read the answer, its file or the stored object, or their chat opens on old messages');
-- And the list says which task she asked about, so her screens can open that chat (asked_by_me).
select inloop_test.ok((select asked_by_me from public.task_list() where id = inloop_test.qa(1))
  and not (select asked_by_me from public.task_list() where id = inloop_test.qa(2)),
  'the task list tells the asker''s screens which task she asked about, and only that one');
select inloop_test.as_user('priya');
select inloop_test.ok(not (select asked_by_me from public.task_list() where id = inloop_test.qa(1)),
  'the list says the person on the task asked for the update, when it was asked of her');
select public.send_message(inloop_test.msg(302), inloop_test.qa(1), 'Nina, the rest by evening.');
select inloop_test.as_user('nina');
select inloop_test.ok(exists (select 1 from public.messages where id = inloop_test.msg(302)),
  'a reply written after the ask doesn''t reach the asker');
-- Reading only: not on the task, and none of a member's rights
select inloop_test.ok(not private.is_task_member(inloop_test.qa(1)), 'asking for an update puts someone on the task');
select inloop_test.refused(format($$select public.send_message(%L, %L, 'Thanks')$$, inloop_test.msg(303), inloop_test.qa(1)),
  'the asker writes in the chat', 'You’re not on this task any more.');
select inloop_test.refused(format($$select public.start_timer(%L)$$, inloop_test.qa(1)),
  'the asker logs time on the task', 'Only the people on this task can log time on it.');
select inloop_test.refused(format($$select public.save_checklist_item(%L, %L, 'Mine')$$, inloop_test.item(301), inloop_test.qa(1)),
  'the asker changes the checklist', 'Only the people on this task can change its checklist.');
select inloop_test.refused(format($$select public.update_task(%L, 'Renamed', '', 'medium', null, null, '{}', false, array[%L]::uuid[])$$,
    inloop_test.qa(1), inloop_test.uid('priya')),
  'the asker changes the task', 'Only the person who created this task can change it.');
select inloop_test.refused(format($$insert into storage.objects (bucket_id, name, owner_id) values ('attachments', %L, %L)$$,
    inloop_test.qa(1) || '/x/nina.pdf', inloop_test.uid('nina')),
  'the asker stores a file in the task');
reset role;
select inloop_test.ok(not exists (select 1 from public.task_assignees where task_id = inloop_test.qa(1)
    and user_id = inloop_test.uid('nina'))
  and not exists (select 1 from public.task_reads where task_id = inloop_test.qa(1) and user_id = inloop_test.uid('nina'))
  and not exists (select 1 from public.notifications where task_id = inloop_test.qa(1) and user_id = inloop_test.uid('nina')),
  'the asker is treated as one of the people on the task: in its people, its reads or its bell rows');
-- And the chat stays shut to a manager who can see nothing of it
select inloop_test.as_user('sanjay');
select inloop_test.ok(not private.asked_for_update(inloop_test.qa(1))
  and public.task_thread(inloop_test.qa(1))->'messages' = '[]',
  'a manager on another team reads a chat whose task they can''t even see');

-- H015: a handover is told to the person it was taken from -----------------------------------------
select inloop_test.as_user('priya');
select public.mark_task_read(inloop_test.qa(2));
select inloop_test.as_user('meera');
select public.send_message(inloop_test.msg(304), inloop_test.qa(2), 'Pay this today.');
select inloop_test.as_user('priya');
select inloop_test.ok((select count(*) from jsonb_array_elements(public.my_notifications()->'items') i
    where (i->'task'->>'id')::uuid = inloop_test.qa(2)) > 0,
  'the handover check starts without the bell rows it is about');
select inloop_test.as_user('meera');
select public.update_task(inloop_test.qa(2), 'Vendor payment', '', 'medium', null, inloop_test.today() + 3, '{}', false,
  array[inloop_test.uid('meera')]);
select inloop_test.as_user('priya');
select inloop_test.ok((select count(*) from jsonb_array_elements(public.my_notifications()->'items') i
    where (i->'task'->>'id')::uuid = inloop_test.qa(2)) = 1
  and (select i->>'kind' = 'handed_over' and i->>'preview' is null and i->'activity' = 'false'
      and i->'actor'->>'full_name' = 'Meera' and i->'task'->>'title' = 'Vendor payment'
    from inloop_test.bell_row(inloop_test.qa(2), 'handed_over') i),
  'the person a task was taken from is told once, with its title and who did it and nothing from inside');
select inloop_test.ok(not exists (select 1 from public.task_list() where id = inloop_test.qa(2))
  and not exists (select 1 from public.task_list(true) where id = inloop_test.qa(2))
  and not exists (select 1 from public.tasks where id = inloop_test.qa(2))
  and public.task_thread(inloop_test.qa(2))->'messages' = '[]'
  and not exists (select 1 from public.messages where task_id = inloop_test.qa(2)),
  'the handover row brings back the task or its chat');
-- The row is a record of that moment: renaming the task afterwards doesn't change what it says
select inloop_test.as_user('meera');
select public.update_task(inloop_test.qa(2), 'Renamed after the handover', '', 'medium', null, inloop_test.today() + 3, '{}', false,
  array[inloop_test.uid('meera')]);
select inloop_test.as_user('priya');
select inloop_test.ok((select i->'task'->>'title' = 'Vendor payment' and i->>'preview' is null
    from inloop_test.bell_row(inloop_test.qa(2), 'handed_over') i),
  'a handover row keeps reading the task''s current title after it is renamed');
-- Leaving a task yourself needs no telling
select inloop_test.as_user('meera');
select public.update_task(inloop_test.qa(3), 'Bank letter', '', 'low', null, null, '{}', false, array[inloop_test.uid('priya')]);
select inloop_test.ok(inloop_test.bell_row(inloop_test.qa(3), 'handed_over') is null,
  'taking yourself off a task tells you about it');

-- H016: a day holds 24 hours -----------------------------------------------------------------------
select inloop_test.as_user('nina');
select public.create_task(inloop_test.qa(4), 'Quarter close', '', 'medium', null, array[inloop_test.uid('nina')]);
select public.create_task(inloop_test.qa(5), 'Audit queries', '', 'medium', null, array[inloop_test.uid('nina')]);
select inloop_test.ok(not exists (select 1 from public.time_entries e where e.user_id = inloop_test.uid('nina')
    and (e.started_at at time zone 'Asia/Kolkata')::date = inloop_test.today()),
  'the day''s-hours checks start with hours already logged today');
reset role; -- Quarter close has been going a few days, so time can go on yesterday as well as today
update public.tasks set created_at = now() - interval '3 days' where id = inloop_test.qa(4);
select inloop_test.as_user('nina');
select public.save_time(inloop_test.entry(302), inloop_test.qa(4), inloop_test.today() - 1, 900); -- 15h yesterday
select public.save_time(inloop_test.entry(300), inloop_test.qa(4), inloop_test.today(), 900); -- and 15h today: its own day
select inloop_test.refused(format($$select public.save_time(%L, %L, inloop_test.today(), 600)$$,
    inloop_test.entry(301), inloop_test.qa(5)),
  'more than 24 hours in one day, on another task',
  'You’ve already logged 15h on ' || to_char(inloop_test.today(), 'FMDD Mon') || '. A day can hold 24 hours.');
select public.save_time(inloop_test.entry(301), inloop_test.qa(5), inloop_test.today(), 540); -- exactly 24 h
select public.save_time(inloop_test.entry(300), inloop_test.qa(4), inloop_test.today(), 60); -- the 15h was a typo for 1h
select inloop_test.ok((select sum(minutes) = 600 from public.time_entries where user_id = inloop_test.uid('nina')
    and (started_at at time zone 'Asia/Kolkata')::date = inloop_test.today()),
  'a day fills to exactly 24 hours, or an entry of your own can''t be corrected down');
select inloop_test.ok((select minutes = 900 from public.time_entries where id = inloop_test.entry(302)),
  'the day''s total takes other days with it');
reset role;

-- The reads' one-pass visibility (private.visible_tasks, 20261024121500_fast_task_list.sql) is exactly
-- the row rules: for everyone here, every task, the bin, private tasks and the deep team included, it
-- holds the tasks can_see_task lets them see, each with is_task_member as its member flag, and nothing else.
select inloop_test.ok(not has_function_privilege('authenticated', 'private.visible_tasks()', 'execute'),
  'people can call the visibility set directly');
do $$
declare
  p record;
  v_seen int := 0;
begin
  for p in select id, full_name from public.profiles loop
    perform set_config('request.jwt.claims', json_build_object('sub', p.id)::text, true);
    if exists ((select v.id, v.member from private.visible_tasks() v
        except select t.id, private.is_task_member(t.id) from public.tasks t where private.can_see_task(t.id))
      union all
      (select t.id, private.is_task_member(t.id) from public.tasks t where private.can_see_task(t.id)
        except select v.id, v.member from private.visible_tasks() v)) then
      raise exception 'FAIL: the reads'' visibility set differs from can_see_task and is_task_member for %', p.full_name;
    end if;
    v_seen := v_seen + (select count(*) from private.visible_tasks());
  end loop;
  perform set_config('request.jwt.claims', '', true);
  perform inloop_test.ok(v_seen > 0, 'the visibility check saw no tasks at all');
end $$;

-- The list's tasks, open work first (private.task_page, 20261027140000_speed.sql): for everyone here, in
-- the list and the bin, with room for a few or all: every open task they can see, however small the
-- cap; the latest finished ones in what room is left; more exactly when finished ones were left out;
-- nothing else, each with is_task_member as its member flag.
select inloop_test.ok(not has_function_privilege('authenticated', 'private.task_page(boolean, int)', 'execute'),
  'people can call the list''s page directly');
-- What the page must hold for the current person: every open task they can see (in the bin, or not),
-- then room's worth of the latest finished ones.
create function inloop_test.page_wanted(p_bin boolean, p_room int) returns table (id uuid, member boolean)
language sql stable as $$
  select t.id, private.is_task_member(t.id) from public.tasks t
  where private.can_see_task(t.id) and (t.deleted_at is not null) = p_bin
    and (t.status <> 'done' or t.id in (
      select d.id from public.tasks d where private.can_see_task(d.id) and (d.deleted_at is not null) = p_bin and d.status = 'done'
      order by d.completed_at desc nulls last, d.id limit p_room)) $$;
do $$
declare
  p record;
  v_bin boolean;
  v_cap int;
  v_open int;
  v_done int;
  v_room int;
  v_over int := 0; -- pages with more open work than the cap
  v_cut int := 0; -- pages with finished work on them and some left out
begin
  for p in select id, full_name from public.profiles loop
    perform set_config('request.jwt.claims', json_build_object('sub', p.id)::text, true);
    foreach v_bin in array array[false, true] loop
      select count(*) filter (where t.status <> 'done'), count(*) filter (where t.status = 'done') into v_open, v_done
      from public.tasks t where private.can_see_task(t.id) and (t.deleted_at is not null) = v_bin;
      -- room for less than their open work, exactly it, one finished task more, and everything
      foreach v_cap in array array[greatest(v_open - 1, 1), greatest(v_open, 1), v_open + 1, 500] loop
        v_room := greatest(v_cap - v_open, 0);
        if exists ((select v.id, v.member from private.task_page(v_bin, v_cap) v
            except select w.id, w.member from inloop_test.page_wanted(v_bin, v_room) w)
          union all
          (select w.id, w.member from inloop_test.page_wanted(v_bin, v_room) w
            except select v.id, v.member from private.task_page(v_bin, v_cap) v)) then
          raise exception 'FAIL: the list''s tasks for % (bin %, cap %) aren''t their open work and latest finished work', p.full_name, v_bin, v_cap;
        end if;
        if (select coalesce(bool_or(v.more), false) is distinct from (v_done > v_room) or bool_or(v.more) <> bool_and(v.more)
            from private.task_page(v_bin, v_cap) v) then
          raise exception 'FAIL: the list says finished work was left out for % (bin %, cap %) when it wasn''t, or not when it was', p.full_name, v_bin, v_cap;
        end if;
        v_over := v_over + (v_open > v_cap)::int;
        v_cut := v_cut + (v_room > 0 and v_done > v_room)::int;
      end loop;
    end loop;
  end loop;
  perform set_config('request.jwt.claims', '', true);
  perform inloop_test.ok(v_over > 0 and v_cut > 0, 'the list''s check never had more open work than room, or finished work to leave out');
end $$;
select inloop_test.as_user('nina');
select inloop_test.ok((select count(*) > 0 and not bool_or(more_done) from public.task_list()),
  'the list says finished work was left out when everything fits');
reset role;

-- Email for a new task, chosen by whoever gives it (20261026130000_task_emails.sql) ----------------------
-- Nina (Top Management) gives the tasks, as anyone may be given work by her. Priya and Aman lose their test devices first, so only the email can ask the app about a row.
reset role;
delete from public.push_subscriptions where user_id in (inloop_test.uid('priya'), inloop_test.uid('aman'));
select inloop_test.as_user('nina');
select public.create_task(inloop_test.qa(6), 'Plain task', '', 'medium', inloop_test.today() + 3, array[inloop_test.uid('priya')]);
select public.create_task_emailed(inloop_test.qa(7), 'Emailed task', 'Send the sheet.', 'high', inloop_test.today() + 4,
  array[inloop_test.uid('priya'), inloop_test.uid('aman')]);
reset role;
create function inloop_test.target(p_who text, p_task uuid) returns jsonb language sql stable as $$
  select public.push_target(n.id) from public.notifications n
  where n.user_id = inloop_test.uid(p_who) and n.task_id = p_task and n.kind = 'assigned' $$;
select inloop_test.ok(inloop_test.target('priya', inloop_test.qa(6)) is null,
  'a task given without the email tick, to someone with no device, is handed to the app to send');
select inloop_test.ok((select t->'email'->>'to' = (select email from public.profiles where id = inloop_test.uid('priya'))
      and t->'email'->>'priority' = 'high' and t->'email'->>'description' = 'Send the sheet.'
      and t->'email'->'with' = '["Aman"]' and t->>'actor' = 'Nina'
    from (select inloop_test.target('priya', inloop_test.qa(7)) t) x),
  'a task given with the email tick isn''t handed to the app with the address, priority, note and the others on it');
select inloop_test.ok((select t->'email'->'with' = '["Priya"]' from (select inloop_test.target('aman', inloop_test.qa(7)) t) x),
  'every person on an emailed task gets their own email, naming the others');
-- Added through the chat: emailed without anyone ticking anything
select inloop_test.as_user('nina');
select public.send_message(inloop_test.msg(305), inloop_test.qa(6), 'Aman, join in.', p_add => array[inloop_test.uid('aman')]);
reset role;
select inloop_test.ok((select t->'email'->>'name' = 'Aman' from (select inloop_test.target('aman', inloop_test.qa(6)) t) x),
  'someone added to a task through its chat isn''t emailed');
-- The flag doesn't linger: the next person added by the plain route is not emailed
select inloop_test.as_user('nina');
select public.create_task(inloop_test.qa(8), 'After', '', 'low', null, array[inloop_test.uid('aman')]);
reset role;
select inloop_test.ok(inloop_test.target('aman', inloop_test.qa(8)) is null, 'the email flag stays on for the next task');
select inloop_test.ok(not exists (select 1 from public.notifications where kind <> 'assigned' and email),
  'only a new task carries an email');
select inloop_test.ok(not has_function_privilege('anon', 'public.create_task_emailed(uuid, text, text, text, date, uuid[], date, text[], boolean)', 'execute'),
  'a visitor gives out an emailed task');

-- Done work always counts (20261027090000_done_work_counts.sql) ---------------------------------------
-- Nina (Top Management) gives Priya a hard task and an easy one; Priya finishes the hard one, Nina
-- approves it, then deletes both. The hard one stays in Priya's numbers, with who deleted it; the easy
-- one, never touched, counts for no one. Meera is Priya's manager.
select inloop_test.as_user('nina');
select public.create_task(inloop_test.qa(9), 'Hard one', '', 'critical', inloop_test.today() + 5, array[inloop_test.uid('priya')]);
select public.create_task(inloop_test.qa(10), 'Easy one', '', 'low', inloop_test.today() + 5, array[inloop_test.uid('priya')]);
select inloop_test.as_user('priya');
update public.tasks set status = 'done' where id = inloop_test.qa(9); -- sent for review
select inloop_test.as_user('nina');
update public.tasks set status = 'done' where id = inloop_test.qa(9); -- approved
select public.bin_task(inloop_test.qa(9));
select public.bin_task(inloop_test.qa(10));
reset role;
select inloop_test.ok(private.has_work(inloop_test.qa(9)) and not private.has_work(inloop_test.qa(10)),
  'a finished task counts as worked on, an untouched one doesn''t');
select inloop_test.ok((select array_agg(x order by x) from public.tasks_kept(array[inloop_test.qa(9), inloop_test.qa(10)]) x) = array[inloop_test.qa(9)],
  'the app''s server is told which deleted tasks to keep');
select inloop_test.ok(not has_function_privilege('authenticated', 'public.tasks_kept(uuid[])', 'execute')
  and not has_function_privilege('anon', 'public.tasks_kept(uuid[])', 'execute'),
  'people can ask the server''s keep list themselves');
select inloop_test.as_user('meera');
select inloop_test.kpi_keep('priya');
select inloop_test.ok((select r->>'deleted_at' is not null from jsonb_array_elements(current_setting('inloop_test.kpi')::jsonb -> 'tasks') r
    where r->>'id' = inloop_test.qa(9)::text)
  and inloop_test.kpi_line('tasks', inloop_test.qa(9)) like '%| submitted Priya %, approved Nina %, binned Nina %'
  and not exists (select 1 from jsonb_array_elements(current_setting('inloop_test.kpi')::jsonb -> 'tasks') r where r->>'id' = inloop_test.qa(10)::text),
  'a deleted task she finished leaves her manager''s view of her numbers, or doesn''t say who deleted it, or the untouched one stays');
select inloop_test.as_user('nina');
select public.restore_task(inloop_test.qa(9));
select inloop_test.as_user('meera');
select inloop_test.kpi_keep('priya');
select inloop_test.ok(inloop_test.kpi_line('tasks', inloop_test.qa(9)) like '%, binned Nina %, restored Nina %',
  'bringing a task back isn''t in its history');

-- Done work stays with the person who did it (20261027090100_keep_workers.sql) -------------------------
-- Nina gives one task to Priya, Aman and herself; Priya logs time on it. Nina can take Aman and herself off,
-- never Priya; Aman, once he has handed it in, stays too, and nobody leaves a finished task. Deactivating
-- Priya still hands her open work over.
select inloop_test.as_user('nina');
select public.create_task(inloop_test.qa(11), 'Shared one', '', 'medium', inloop_test.today() + 5,
  array[inloop_test.uid('priya'), inloop_test.uid('aman'), inloop_test.uid('nina')]);
select public.create_task(inloop_test.qa(12), 'Handed in', '', 'medium', inloop_test.today() + 5,
  array[inloop_test.uid('priya'), inloop_test.uid('aman')]);
select inloop_test.as_user('priya');
select public.save_time(inloop_test.entry(410), inloop_test.qa(11), inloop_test.today(), 30);
select inloop_test.as_user('aman');
update public.tasks set status = 'done' where id = inloop_test.qa(12); -- sent for review
select inloop_test.as_user('nina');
select inloop_test.refused($$select public.update_task(inloop_test.qa(11), 'Shared one', '', 'medium', null, inloop_test.today() + 5,
    '{}', false, array[inloop_test.uid('aman')])$$,
  'the giver takes off someone who logged time on it',
  'Priya has done work on this task, so they stay on it. That work counts in their numbers.');
select inloop_test.refused($$delete from public.task_assignees where task_id = inloop_test.qa(11) and user_id = inloop_test.uid('priya')$$,
  'the giver takes her off straight at the table');
select public.update_task(inloop_test.qa(11), 'Shared one', '', 'medium', null, inloop_test.today() + 5, '{}', false,
  array[inloop_test.uid('priya')]);
select inloop_test.ok((select array_agg(user_id) from public.task_assignees where task_id = inloop_test.qa(11)) = array[inloop_test.uid('priya')],
  'someone who did nothing on it, or its giver, can''t be taken off');
select inloop_test.refused($$select public.update_task(inloop_test.qa(12), 'Handed in', '', 'medium', null, inloop_test.today() + 5,
    '{}', false, array[inloop_test.uid('priya')])$$,
  'the giver takes off the one who handed it in');
select public.update_task(inloop_test.qa(12), 'Handed in', '', 'medium', null, inloop_test.today() + 5, '{}', false,
  array[inloop_test.uid('aman')]);
update public.tasks set status = 'done' where id = inloop_test.qa(12); -- approved
select public.update_task(inloop_test.qa(12), 'Handed in', '', 'medium', null, inloop_test.today() + 5, '{}', false,
  array[inloop_test.uid('aman'), inloop_test.uid('meera')]);
select inloop_test.refused($$select public.update_task(inloop_test.qa(12), 'Handed in', '', 'medium', null, inloop_test.today() + 5,
    '{}', false, array[inloop_test.uid('aman')])$$,
  'the giver takes someone off a finished task');
select public.deactivate_user(inloop_test.uid('priya'), inloop_test.uid('meera'));
select inloop_test.ok((select array_agg(user_id) from public.task_assignees where task_id = inloop_test.qa(11)) = array[inloop_test.uid('meera')],
  'deactivating someone doesn''t hand over an open task they had logged time on');
reset role;
select inloop_test.ok(not has_function_privilege('authenticated', 'private.worked_on(uuid, uuid)', 'execute'),
  'people can run the worked-on check themselves');

-- QA fixes, third batch (20261027100000_qa_fixes_3.sql) ----------------------------------------------
-- Nina (Top Management) gives Aman the tasks. By number: 13 sent back, then reopened (the bell's words, a
-- reason that stays, a name added in an edit) · 14 Ivy's own and 15 Nina's for Ivy (Ivy leaves) · 16 a
-- forgotten timer · 17 Aman's own, 18 finished before he was put on it, 19 finished after (his card).
-- Jay is invited and hasn't joined.
\o /dev/null
reset role;
set local request.jwt.claims = '';
insert into inloop_test.people values ('ivy', '00000000-0000-0000-0000-000000000019'), ('jay', '00000000-0000-0000-0000-000000000020');
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
values (inloop_test.uid('ivy'), 'ivy@inloop.test', '{"full_name": "Ivy"}', now()),
  (inloop_test.uid('jay'), 'jay@inloop.test', '{"full_name": "Jay"}', null);
select inloop_test.ok(not has_function_privilege('anon', 'public.edit_message(uuid, text, uuid[])', 'execute')
  and has_function_privilege('authenticated', 'public.edit_message(uuid, text, uuid[])', 'execute')
  and not has_function_privilege('authenticated', 'public.push_target(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'private.timer_capped()', 'execute')
  and not has_function_privilege('anon', 'public.team_overview(date, date)', 'execute')
  and has_function_privilege('authenticated', 'public.team_overview(date, date)', 'execute'),
  'the batch''s functions are open to the wrong people, or closed to the right ones');

-- H054: every unread row the badge counts is in the list ------------------------------------------
-- Om has an unread row from two days ago under 35 newer ones he has read.
insert into public.notifications (user_id, task_id, kind, actor_id, created_at)
values (inloop_test.uid('om'), inloop_test.dash(4), 'approved', inloop_test.uid('kiran'), now() - interval '2 days');
insert into public.notifications (user_id, task_id, kind, actor_id, read_at, created_at)
select inloop_test.uid('om'), inloop_test.dash(4), 'update_asked', inloop_test.uid('kiran'), now(), now() - interval '1 day' + n * interval '1 minute'
from generate_series(1, 35) n;
select inloop_test.as_user('om');
select inloop_test.ok((select (b->>'unread')::int = (select count(*) from jsonb_array_elements(b->'items') i where i->'read_at' = 'null')
    and jsonb_array_length(b->'items') >= 30
    and exists (select 1 from jsonb_array_elements(b->'items') i
      where i->>'kind' = 'approved' and (i->'task'->>'id')::uuid = inloop_test.dash(4) and i->'read_at' = 'null')
  from (select public.my_notifications() b) x),
  'the bell counts an unread row that its list leaves out');

-- H055: the bell tells a send-back from a reopen ---------------------------------------------------
select inloop_test.as_user('nina');
select public.create_task(inloop_test.qa(13), 'Stock report', '', 'medium', inloop_test.today() + 3, array[inloop_test.uid('aman')]);
select inloop_test.as_user('aman');
select public.save_push(inloop_test.device(20), repeat('B', 87), repeat('a', 22)); -- his devices went above
update public.tasks set status = 'done' where id = inloop_test.qa(13); -- for review
select inloop_test.as_user('nina');
select public.reopen_task(inloop_test.qa(13), 'Add the closing stock.'); -- sent back
select inloop_test.as_user('aman');
update public.tasks set status = 'done' where id = inloop_test.qa(13);
select inloop_test.as_user('nina');
update public.tasks set status = 'done' where id = inloop_test.qa(13); -- approved
select public.reopen_task(inloop_test.qa(13), 'The auditor wants it by store.'); -- reopened
select inloop_test.as_user('aman');
select inloop_test.ok((select array_agg((i->>'back') || ' ' || (i->>'preview') order by i->>'preview')
    from jsonb_array_elements(public.my_notifications()->'items') i
    where (i->'task'->>'id')::uuid = inloop_test.qa(13) and i->>'kind' = 'reopened')
  = array['true Add the closing stock.', 'false The auditor wants it by store.'],
  'the bell calls a send-back from review a reopen, or a reopen after approval a send-back');
set role service_role;
select inloop_test.ok((select string_agg(m.body || ' ' || (public.push_target(n.id)->>'back'), ', ' order by m.body)
    from public.notifications n join public.messages m on m.id = n.message_id
    where n.user_id = inloop_test.uid('aman') and n.task_id = inloop_test.qa(13) and n.kind = 'reopened')
  = 'Add the closing stock. true, The auditor wants it by store. false',
  'the pop-up can''t tell a send-back from a reopen');
reset role;

-- H026: a reason says it stays as written; any other message doesn't ----------------------------------
select inloop_test.as_user('nina');
select public.send_message(inloop_test.msg(310), inloop_test.qa(13), 'Thanks.');
select inloop_test.ok((select bool_and((m->>'locked')::boolean = (m->>'body' in ('Add the closing stock.', 'The auditor wants it by store.')))
    and count(*) filter (where (m->>'locked')::boolean) = 2
  from jsonb_array_elements(public.task_thread(inloop_test.qa(13))->'messages') m where m->>'kind' = 'text'),
  'the chat offers to edit a reason, or keeps another message from being edited');

-- H075: a name added in an edit is told, once ------------------------------------------------------
select public.edit_message(inloop_test.msg(310), 'Thanks, @Aman.', array[inloop_test.uid('aman'), inloop_test.uid('sanjay')]);
select public.edit_message(inloop_test.msg(310), 'Thanks, @Aman!', array[inloop_test.uid('aman')]); -- edited again, the same name
reset role;
select inloop_test.ok((select string_agg(t.name || ': ' || n.preview, ', ') from public.notifications n
    join inloop_test.people t on t.id = n.user_id
    where n.message_id = inloop_test.msg(310) and n.kind = 'mention') = 'aman: Thanks, @Aman!'
  and (select mentions = array[inloop_test.uid('aman'), inloop_test.uid('sanjay')]
    or mentions = array[inloop_test.uid('sanjay'), inloop_test.uid('aman')] from public.messages where id = inloop_test.msg(310)),
  'a name added while editing doesn''t tell the person, or tells them twice, or tells someone not on the task');

-- H019: an extension says so, from the date it moved on from (H13 had lost its date first) -----------
select inloop_test.ok(exists (select 1 from public.messages where task_id = inloop_test.h(13) and kind = 'activity'
    and body = 'extended the due date from ' || to_char(inloop_test.today() + 5, 'FMDD Mon')
      || ' to ' || to_char(inloop_test.today() + 8, 'FMDD Mon')),
  'an extension after the date was removed doesn''t say which date it moved on from');

-- H094: a leaver's handover is written down, once a task -------------------------------------------
select inloop_test.as_user('ivy');
select public.create_task(inloop_test.qa(14), 'Ivy''s list', '', 'low', null, array[inloop_test.uid('ivy')]);
select inloop_test.as_user('nina');
select public.create_task(inloop_test.qa(15), 'Price check', '', 'low', null, array[inloop_test.uid('ivy')]);
reset role; -- made yesterday, so someone put on them now would get an "added" line
update public.tasks set created_at = created_at - interval '1 day' where id in (inloop_test.qa(14), inloop_test.qa(15));
select inloop_test.as_user('nina');
select public.deactivate_user(inloop_test.uid('ivy'), inloop_test.uid('aman'));
reset role;
select inloop_test.ok(inloop_test.wording_lines(inloop_test.qa(14)) = array['Nina moved this from Ivy to Aman']
  and inloop_test.wording_lines(inloop_test.qa(15)) = array['Nina moved this from Ivy to Aman'],
  'a task moved on from someone who left doesn''t say so once, from whom to whom');
select inloop_test.ok((select (created_by, made_by) = (inloop_test.uid('aman'), inloop_test.uid('ivy'))
    from public.tasks where id = inloop_test.qa(14))
  and (select created_by = inloop_test.uid('nina') and made_by is null from public.tasks where id = inloop_test.qa(15)),
  'a task the leaver made forgets who made it, or one they were only on says they made it');
select inloop_test.as_user('aman');
select inloop_test.ok(public.task_thread(inloop_test.qa(14))->'made_by'->>'full_name' = 'Ivy'
  and public.task_thread(inloop_test.qa(15))->'made_by' = 'null',
  'Activity can''t name who made a task that moved on');

-- H095: a timer forgotten for more than a day stops at 24 hours, and says so -------------------------
select inloop_test.as_user('nina');
select public.create_task(inloop_test.qa(16), 'Cycle count', '', 'low', null, array[inloop_test.uid('aman')]);
select inloop_test.as_user('aman');
select public.start_timer(inloop_test.qa(16));
reset role; -- left on overnight and all the next day
update public.time_entries set started_at = now() - interval '30 hours'
where task_id = inloop_test.qa(16) and user_id = inloop_test.uid('aman') and minutes is null;
select inloop_test.as_user('aman');
select public.stop_timer(inloop_test.qa(16));
select public.start_timer(inloop_test.qa(16));
reset role; -- two hours, this time
update public.time_entries set started_at = now() - interval '2 hours'
where task_id = inloop_test.qa(16) and user_id = inloop_test.uid('aman') and minutes is null;
select inloop_test.as_user('aman');
select public.stop_timer(inloop_test.qa(16));
select inloop_test.ok((select r->'actor' = 'null' and r->'task'->>'title' = 'Cycle count' and r->'read_at' = 'null'
  from inloop_test.bell_row(inloop_test.qa(16), 'timer_capped') r),
  'a timer stopped at the 24-hour limit doesn''t tell its person');
reset role;
select inloop_test.ok((select array_agg(minutes order by minutes) from public.time_entries where task_id = inloop_test.qa(16)) = array[120, 1440]
  and (select count(*) from public.notifications where task_id = inloop_test.qa(16) and kind = 'timer_capped') = 1,
  'a timer that ran 2 hours says it stopped at the limit');

-- H099: Deadlines' timers on are the team's and your own --------------------------------------------
select inloop_test.as_user('kiran');
select (public.team_dashboard()->'counts'->>'running_now')::int as running0 \gset
select public.start_timer(inloop_test.dash(7)); -- his own task for Lata
select inloop_test.ok((public.team_dashboard()->'counts'->>'running_now')::int = :running0 + 1,
  'a manager''s own running timer isn''t among the timers on');
select public.stop_timer(inloop_test.dash(7));

-- H102: a card counts the work its person's KPI page shows; H048: someone invited is shown as such ----
select inloop_test.as_user('nina');
select open_assigned as open0, done_7d as done0 from public.team_overview() where id = inloop_test.uid('aman') \gset
select inloop_test.as_user('aman');
select public.create_task(inloop_test.qa(17), 'Note to self', '', 'low', null, array[inloop_test.uid('aman')]);
reset role; -- two tasks finished yesterday: one he was put on only afterwards, one he had for two days before
insert into public.tasks (id, title, created_by, status, completed_at)
values (inloop_test.qa(18), 'Added after', inloop_test.uid('nina'), 'done', now() - interval '1 day'),
  (inloop_test.qa(19), 'His all along', inloop_test.uid('nina'), 'done', now() - interval '1 day');
insert into public.task_assignees (task_id, user_id, created_at)
values (inloop_test.qa(18), inloop_test.uid('aman'), now()), (inloop_test.qa(19), inloop_test.uid('aman'), now() - interval '3 days');
select inloop_test.as_user('nina');
select inloop_test.ok((select (open_assigned, done_7d) = (:open0, :done0 + 1) from public.team_overview() where id = inloop_test.uid('aman')),
  'a card counts a task its person gave themselves, or one finished before it was theirs');
select inloop_test.ok((select joined_at is null from public.team_overview() where id = inloop_test.uid('jay'))
  and (select joined_at is not null from public.team_overview() where id = inloop_test.uid('aman')),
  'the overview can''t tell someone invited from someone who joined');

-- Late work sent back with a new date (20261027110000_sendback_date_undo.sql) -------------------------
-- Tasks 20 and 21: Nina → Aman, both overdue.
reset role;
select inloop_test.ok(not has_function_privilege('anon', 'public.reopen_task(uuid, text, date)', 'execute')
  and has_function_privilege('authenticated', 'public.reopen_task(uuid, text, date)', 'execute')
  and not has_function_privilege('anon', 'public.undo_due_change(uuid, date, date)', 'execute')
  and has_function_privilege('authenticated', 'public.undo_due_change(uuid, date, date)', 'execute'),
  'visitors can reopen or undo, or people can''t');
select inloop_test.as_user('nina');
select public.create_task(inloop_test.qa(20), 'Stock report', '', 'medium', inloop_test.today() - 2, array[inloop_test.uid('aman')]);
select public.create_task(inloop_test.qa(21), 'Store returns', '', 'medium', inloop_test.today() - 1, array[inloop_test.uid('aman')]);
select inloop_test.as_user('aman');
update public.tasks set status = 'done' where id in (inloop_test.qa(20), inloop_test.qa(21)); -- in review
select inloop_test.as_user('nina');
select inloop_test.refused($$select public.reopen_task(inloop_test.qa(20), 'Add the stores.', inloop_test.today() - 2)$$,
  'sending back with the date it has', 'Choose a date after the current due date.');
select inloop_test.ok((select status = 'in_review' from public.tasks where id = inloop_test.qa(20)),
  'a refused date sends the work back anyway');
select public.reopen_task(inloop_test.qa(20), 'Add the closing stock by store.', inloop_test.today() + 3);
select public.reopen_task(inloop_test.qa(21), 'One store is missing.'); -- no date: as before
select inloop_test.ok((select (status, due_date) = ('in_progress', inloop_test.today() + 3) from public.tasks where id = inloop_test.qa(20))
  and (select (status, due_date) = ('in_progress', inloop_test.today() - 1) from public.tasks where id = inloop_test.qa(21)),
  'a send-back with a new date doesn''t move both, or one without moves the date');
select inloop_test.ok(inloop_test.wording_lines(inloop_test.qa(20)) @> array['Nina sent this back',
    'Nina extended the due date from ' || to_char(inloop_test.today() - 2, 'FMDD Mon') || ' to ' || to_char(inloop_test.today() + 3, 'FMDD Mon')],
  'Activity doesn''t say the send-back and the extension');
select inloop_test.as_user('aman');
select inloop_test.ok(inloop_test.bell(inloop_test.qa(20)) = array['assigned', 'extended', 'reopened']
  and (select r->>'preview' = 'Now due ' || to_char(inloop_test.today() + 3, 'Dy FMDD Mon') from inloop_test.bell_row(inloop_test.qa(20), 'extended') r)
  and inloop_test.bell(inloop_test.qa(21)) = array['assigned', 'reopened'],
  'the assignee isn''t told of the send-back and the new date');
reset role;
select inloop_test.ok(inloop_test.moves(inloop_test.qa(20)) = 'Nina -2 to 3'
  and inloop_test.reasons(inloop_test.qa(20)) = array['Add the closing stock by store.', 'Add the closing stock by store.']
  and inloop_test.history(inloop_test.qa(20)) like '%submitted Aman, due Nina, returned Nina'
  and inloop_test.moves(inloop_test.qa(21)) = '',
  'the history doesn''t keep the send-back and an Extend, both with the reason');

-- Undo after dragging a deadline earlier ------------------------------------------------------------
-- Task 22: Nina → Aman, from 2 days on to 6.
select inloop_test.as_user('nina');
select public.create_task(inloop_test.qa(22), 'Shelf audit', '', 'medium', inloop_test.today() + 6, array[inloop_test.uid('aman')],
  inloop_test.today() + 2);
select inloop_test.refused($$select public.undo_due_change(inloop_test.qa(22), inloop_test.today() + 7)$$,
  'undoing with no move to undo', 'That change can’t be undone any more.');
update public.tasks set start_date = inloop_test.today(), due_date = inloop_test.today() + 4 where id = inloop_test.qa(22); -- the drag
select inloop_test.refused($$select public.undo_due_change(inloop_test.qa(22), inloop_test.today() + 7)$$,
  'undoing to another date', 'That change can’t be undone any more.');
select inloop_test.as_user('aman');
select inloop_test.refused($$select public.undo_due_change(inloop_test.qa(22), inloop_test.today() + 6)$$,
  'an assignee undoes the move', 'Only the person who gave this task can move its due date.');
select inloop_test.as_user('nina');
select public.undo_due_change(inloop_test.qa(22), inloop_test.today() + 6, inloop_test.today() + 2);
select inloop_test.ok((select (start_date, due_date) = (inloop_test.today() + 2, inloop_test.today() + 6) from public.tasks where id = inloop_test.qa(22)),
  'Undo doesn''t put back both dates');
select inloop_test.refused($$select public.undo_due_change(inloop_test.qa(22), inloop_test.today() + 4)$$,
  'undoing the undo', 'That change can’t be undone any more.');
select inloop_test.refused($$update public.tasks set due_date = inloop_test.today() + 8 where id = inloop_test.qa(22)$$,
  'a later date straight after an undo', 'To move the due date later, use Extend and say why.');
select inloop_test.ok(inloop_test.wording_lines(inloop_test.qa(22)) = array[
    'Nina changed the due date to ' || to_char(inloop_test.today() + 4, 'FMDD Mon'),
    'Nina put the due date back to ' || to_char(inloop_test.today() + 6, 'FMDD Mon')],
  'Activity doesn''t say the date was put back');
update public.tasks set due_date = inloop_test.today() + 5 where id = inloop_test.qa(22); -- earlier again, then 30 seconds pass
reset role;
update private.task_events set created_at = now() - interval '31 seconds'
where id = (select max(id) from private.task_events where task_id = inloop_test.qa(22));
select inloop_test.ok(inloop_test.moves(inloop_test.qa(22)) = 'Nina 6 to 4, Nina 4 to 6, Nina 6 to 5',
  'the history doesn''t keep the move and its undo');
select inloop_test.as_user('nina');
select inloop_test.refused($$select public.undo_due_change(inloop_test.qa(22), inloop_test.today() + 6)$$,
  'undoing after 30 seconds', 'That change can’t be undone any more.');
select inloop_test.ok((select due_date = inloop_test.today() + 5 from public.tasks where id = inloop_test.qa(22)),
  'a refused undo moves the date');

-- Leave in search, the task panel and the KPI page (the owner, 27 Oct 2026) ----------------------------
-- Leah, new on Kiran's team: her leave is written down as it is set, and Kiran's view of her carries it.
-- Tasks, by number: 1 Kiran → Leah alone · 2 Kiran → Leah and Lata.
reset role;
set local request.jwt.claims = '';
insert into inloop_test.people values ('leah', '00000000-0000-0000-0000-000000000021');
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
values (inloop_test.uid('leah'), 'leah@inloop.test', '{"full_name": "Leah Roy"}', now());
create function inloop_test.lv(p_n int) returns uuid language sql immutable as $$
  select ('fb000000-0000-0000-0000-' || lpad(p_n::text, 12, '0'))::uuid $$;
-- Leah's leave as written down, oldest first, in days from today: '-3..-1, 0..1'.
create function inloop_test.leave() returns text language sql stable as $$
  select coalesce(string_agg((from_day - inloop_test.today()) || '..' || (until_day - inloop_test.today()), ', ' order by from_day), '')
  from private.leave_periods where user_id = inloop_test.uid('leah') $$;
select inloop_test.ok(not has_table_privilege('authenticated', 'private.leave_periods', 'select')
  and not has_table_privilege('anon', 'private.leave_periods', 'select')
  and not has_function_privilege('anon', 'public.set_away(uuid, date)', 'execute')
  and has_function_privilege('authenticated', 'public.set_away(uuid, date)', 'execute')
  and not has_function_privilege('anon', 'public.task_list(boolean)', 'execute')
  and has_function_privilege('authenticated', 'public.task_list(boolean)', 'execute')
  and has_function_privilege('authenticated', 'public.person_kpis(uuid, date, date)', 'execute'),
  'the leave record is open to the wrong people, or its functions closed to the right ones');
select inloop_test.as_user('arjun');
select public.move_people(jsonb_build_array(inloop_test.move('leah', 3, 'kiran')));

select inloop_test.as_user('leah');
select public.set_away(inloop_test.uid('leah'), inloop_test.today() + 4);
select inloop_test.as_user('kiran');
select public.set_away(inloop_test.uid('leah'), inloop_test.today() + 6); -- her manager moves it
reset role;
select inloop_test.ok(inloop_test.leave() = '0..6'
  and (select set_by = inloop_test.uid('kiran') from private.leave_periods where user_id = inloop_test.uid('leah')),
  'leave set and then moved isn''t one stretch from today, or doesn''t say who moved it');
select inloop_test.as_user('leah');
select public.set_away(inloop_test.uid('leah'), null); -- back the day it began
reset role;
select inloop_test.ok(inloop_test.leave() = '', 'leave ended the day it began is still written down');
-- A leave that began three days ago, written straight in (set_away only ever starts one today).
insert into private.leave_periods (user_id, from_day, until_day)
values (inloop_test.uid('leah'), inloop_test.today() - 3, inloop_test.today() + 2);
update public.profiles set away_until = inloop_test.today() + 2 where id = inloop_test.uid('leah');
select inloop_test.as_user('leah');
select public.set_away(inloop_test.uid('leah'), null); -- I'm back
select public.set_away(inloop_test.uid('leah'), inloop_test.today() + 1); -- away again
reset role;
select inloop_test.ok(inloop_test.leave() = '-3..-1, 0..1',
  'I''m back doesn''t end the leave yesterday, or the next leave changes the one before');
-- Her own leave set two days ago, stretched by her today: the new days are a stretch set today, so they
-- can't excuse work that was already late (lib/kpi.ts); her manager's change stays one stretch.
reset role;
update private.leave_periods set set_at = now() - interval '2 days', set_by = inloop_test.uid('leah')
where user_id = inloop_test.uid('leah') and from_day = inloop_test.today();
select inloop_test.as_user('leah');
select public.set_away(inloop_test.uid('leah'), inloop_test.today() + 3);
reset role;
select inloop_test.ok(inloop_test.leave() = '-3..-1, 0..1, 2..3'
  and (select (set_at at time zone 'Asia/Kolkata')::date = inloop_test.today() from private.leave_periods
    where user_id = inloop_test.uid('leah') and from_day = inloop_test.today() + 2),
  'stretching your own leave rewrites the day it was set');
select inloop_test.as_user('leah');
select public.set_away(inloop_test.uid('leah'), inloop_test.today() + 1); -- and back to Wednesday
reset role;
select inloop_test.ok(inloop_test.leave() = '-3..-1, 0..1', 'shortening a leave leaves a stretch past its end');
select inloop_test.as_user('leah');
select public.set_away(inloop_test.uid('leah'), inloop_test.today() - 2); -- a last day already gone
reset role;
select inloop_test.ok(inloop_test.leave() = '-3..-1', 'leave set to end before it began is still written down');

select inloop_test.as_user('leah');
select public.set_away(inloop_test.uid('leah'), inloop_test.today() + 1);
select inloop_test.as_user('kiran');
select public.create_task(inloop_test.lv(1), 'Shelf audit', '', 'medium', inloop_test.today() - 2, array[inloop_test.uid('leah')]);
select public.create_task(inloop_test.lv(2), 'Price tags', '', 'medium', null, array[inloop_test.uid('leah'), inloop_test.uid('lata')]);
select inloop_test.ok((select string_agg((t->>'title') || ' ' || (t->>'solo'), ', ' order by t->>'title')
    from jsonb_array_elements(public.person_kpis(inloop_test.uid('leah'), inloop_test.today() - 29, inloop_test.today())->'tasks') t)
    = 'Price tags false, Shelf audit true'
  and public.person_kpis(inloop_test.uid('leah'), inloop_test.today() - 29, inloop_test.today())->'leave'
    = jsonb_build_array(jsonb_build_object('from', inloop_test.today() - 3, 'until', inloop_test.today() - 1, 'self', true, 'set', inloop_test.today()),
      jsonb_build_object('from', inloop_test.today(), 'until', inloop_test.today() + 1, 'self', true, 'set', inloop_test.today())),
  'her KPI page can''t tell her leave, or which of her tasks are hers alone');
select inloop_test.ok((select a->>'away_until' from public.task_list() t, jsonb_array_elements(t.assignees) a
    where t.id = inloop_test.lv(1)) = (inloop_test.today() + 1)::text
  and (select t.created_by ? 'away_until' from public.task_list() t where t.id = inloop_test.lv(1)),
  'the list doesn''t carry the leave of the people on a task');
select inloop_test.as_user('lata');
select inloop_test.refused(format($$select public.person_kpis(%L, %L, %L)$$, inloop_test.uid('leah'), inloop_test.today() - 29, inloop_test.today()),
  'a colleague reads someone''s leave record through their KPI page', 'You can see the numbers of the people below you.');

-- Ticks, and opening a task counts as Got it (20261027130000_ticks_got_it.sql) ---------------------------
-- Task 23: Nina → Aman + Meera, with a message; Sanjay, above Aman, asks for an update. Task 24: Nina →
-- Aman, handed in before he opened it. Ravi was deactivated above.
reset role;
set local request.jwt.claims = '';
select inloop_test.ok(not has_function_privilege('anon', 'public.mark_received()', 'execute')
  and has_function_privilege('authenticated', 'public.mark_received()', 'execute')
  and not has_function_privilege('anon', 'public.saw_task(uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.saw_task(uuid)', 'execute')
  and not has_table_privilege('authenticated', 'private.presence', 'select'),
  'the ticks'' functions are open to the wrong people, or closed to the right ones, or their times can be read');
-- One other member's entry in the chat's reads, as the current person's task_thread shows it.
create function inloop_test.read_of(p_task uuid, p_name text) returns jsonb language sql stable as $$
  select r from jsonb_array_elements(public.task_thread(p_task)->'reads') r where (r->>'id')::uuid = inloop_test.uid(p_name) $$;
create function inloop_test.reads(p_task uuid) returns text language sql stable as $$
  select coalesce(string_agg(p.name, ' ' order by p.name), '') from jsonb_array_elements(public.task_thread(p_task)->'reads') r
  join inloop_test.people p on p.id = (r->>'id')::uuid $$;

select inloop_test.as_user('nina');
select public.create_task(inloop_test.qa(23), 'Price list', '', 'medium', inloop_test.today() + 3,
  array[inloop_test.uid('aman'), inloop_test.uid('meera')]);
select public.create_task(inloop_test.qa(24), 'Rate card', '', 'medium', inloop_test.today() + 3, array[inloop_test.uid('aman')]);
select public.send_message(inloop_test.msg(320), inloop_test.qa(23), 'The new prices are in.');
select inloop_test.ok(inloop_test.reads(inloop_test.qa(23)) = 'aman meera'
  and (select bool_and(r->'read_at' = 'null' and r->'received_at' = 'null')
    from jsonb_array_elements(public.task_thread(inloop_test.qa(23))->'reads') r),
  'the chat doesn''t list the others for its ticks, or says they have it already');
reset role;
set local request.jwt.claims = '';
select public.mark_received(); -- nobody signed in
select inloop_test.as_user('ravi');
select public.mark_received(); -- deactivated
select inloop_test.as_user('aman');
select public.mark_received(); -- his bell loads
select inloop_test.as_user('meera');
select public.mark_task_read(inloop_test.qa(23)); -- she opens the chat
reset role;
select inloop_test.ok((select string_agg(p.name, ' ') from private.presence x join inloop_test.people p on p.id = x.user_id) = 'aman',
  'the app reaching someone stamps anyone else, nobody, or someone deactivated');
select inloop_test.as_user('nina');
select inloop_test.ok((select r->'received_at' <> 'null' and r->'read_at' = 'null' from inloop_test.read_of(inloop_test.qa(23), 'aman') r)
  and (select r->'read_at' <> 'null' from inloop_test.read_of(inloop_test.qa(23), 'meera') r),
  'the ticks don''t hear that the message reached Aman, or that Meera read it');
select inloop_test.as_user('aman');
select inloop_test.ok(inloop_test.reads(inloop_test.qa(23)) = 'meera nina', 'a member''s reads hold themself, or leave someone out');
select inloop_test.as_user('arjun');
select inloop_test.ok(inloop_test.reads(inloop_test.qa(23)) = 'aman meera nina',
  'the owner, off the task, gets no ticks for their messages in it');
select inloop_test.as_user('sanjay');
select public.ask_for_update(inloop_test.qa(23));
select inloop_test.ok(jsonb_array_length(public.task_thread(inloop_test.qa(23))->'messages') > 0
    and public.task_thread(inloop_test.qa(23))->'reads' = '[]',
  'the update''s asker can''t read the chat, or sees who has read and received it');

-- Got it on open: Meera opened the chat, Aman opens the task, twice, then taps Got it too; Nina, who
-- gave it, opens both. Task 24 was handed in first, so opening it is no Got it.
select inloop_test.as_user('aman');
update public.tasks set status = 'done' where id = inloop_test.qa(24); -- for review
select public.saw_task(inloop_test.qa(23));
select public.saw_task(inloop_test.qa(23));
update public.task_assignees set acknowledged_at = now() where task_id = inloop_test.qa(23);
select public.saw_task(inloop_test.qa(24));
select public.mark_task_read(inloop_test.qa(24));
select inloop_test.as_user('nina');
select public.saw_task(inloop_test.qa(23));
select public.mark_task_read(inloop_test.qa(23));
select inloop_test.ok(inloop_test.wording_lines(inloop_test.qa(23)) = array['Aman saw this task', 'Meera saw this task', 'Sanjay asked for an update']
  and (select bool_and(acknowledged_at = now()) from public.task_assignees where task_id = inloop_test.qa(23)),
  'opening a task isn''t its Got it, at the server''s time, once, in its own words');
select inloop_test.ok((select acknowledged_at is null from public.task_assignees where task_id = inloop_test.qa(24))
  and inloop_test.wording_lines(inloop_test.qa(24)) = array['Aman sent this for review'],
  'opening work already handed in counts as its Got it');

-- Who gives tasks to whom (20261029110000_peer_tasks.sql) -------------------------------------------
-- Anyone on your level or below; same level, the assignee's Done is final and the giver hears it;
-- given from outside the assignee's line, their manager hears it. 1 Lata → Aman · 2 Meera → Sanjay ·
-- 3 Meera → Aman · 4 Meera → Tara · 5 Arjun → Nina · 6 Nina → Aman, private · 7 Nina → Aman ·
-- 8 Lata → Om, both Kiran's.
reset role;
set local request.jwt.claims = '';
create function inloop_test.peer(p_n int) returns uuid language sql immutable as $$
  select ('7eed0000-0000-0000-0000-' || lpad(p_n::text, 12, '0'))::uuid $$;
-- Everyone's rows of one kind on one peer task, whoever is signed in (the bell shows only your own).
create function inloop_test.rows(p_task int, p_kind text) returns text[] language sql stable security definer as $$
  select coalesce(array_agg(p.name || ':' || coalesce(n.preview, '') order by p.name), '{}')
  from public.notifications n join inloop_test.people p on p.id = n.user_id
  where n.task_id = inloop_test.peer(p_task) and n.kind = p_kind $$;
select inloop_test.ok((select array_agg(p.name || '>' || coalesce(b.name, '-') order by p.name) from public.profiles x
    join inloop_test.people p on p.id = x.id left join inloop_test.people b on b.id = x.manager_id
    where p.name in ('aman', 'arjun', 'lata', 'meera', 'neel', 'nina', 'sanjay', 'tara') and x.deactivated_at is null)
    = array['aman>sanjay', 'arjun>-', 'lata>kiran', 'meera>arjun', 'neel>meera', 'nina>-', 'sanjay>arjun', 'tara>neel'],
  'peer tasks: the team as these checks expect it');

select inloop_test.as_user('lata');
select inloop_test.refused(format($$select public.create_task(%L, 'x', '', 'low', null, array[%L]::uuid[])$$,
    inloop_test.peer(9), inloop_test.uid('sanjay')),
  'an employee gives a manager a task');
select public.create_task(inloop_test.peer(1), 'Stock count', '', 'medium', null, array[inloop_test.uid('aman')]);
select inloop_test.ok(inloop_test.rows(1, 'team_task') = array['sanjay:Aman'],
  'an employee gives another team''s employee a task, and only that employee''s manager hears who');
select inloop_test.as_user('aman');
update public.tasks set status = 'done' where id = inloop_test.peer(1);
select inloop_test.ok((select status = 'done' and completed_at is not null from public.tasks where id = inloop_test.peer(1))
    and inloop_test.rows(1, 'finished') = array['lata:'] and inloop_test.rows(1, 'review') = '{}',
  'same level: the assignee''s Done is final, and the giver hears it finished');
select inloop_test.as_user('sanjay');
select inloop_test.ok(exists (select 1 from public.notifications where task_id = inloop_test.peer(1) and kind = 'team_task'),
  'the manager sees that row in their bell');

select inloop_test.as_user('meera');
select public.create_task(inloop_test.peer(2), 'Rate card', '', 'low', null, array[inloop_test.uid('sanjay')]);
select public.create_task(inloop_test.peer(3), 'Shelf labels', '', 'low', null, array[inloop_test.uid('aman')]);
select public.create_task(inloop_test.peer(4), 'Petty cash', '', 'low', null, array[inloop_test.uid('tara')]);
select inloop_test.ok(inloop_test.rows(3, 'team_task') = array['sanjay:Aman'] and inloop_test.rows(2, 'team_task') = '{}'
    and inloop_test.rows(4, 'team_task') = '{}',
  'a manager gives another team''s employee a task, and that employee''s manager hears it; a fellow manager under the same boss, or their own people (down the line too), no one does');
select inloop_test.as_user('sanjay');
update public.tasks set status = 'done' where id = inloop_test.peer(2);
select inloop_test.ok((select status from public.tasks where id = inloop_test.peer(2)) = 'done' and inloop_test.rows(2, 'finished') = array['meera:'],
  'a manager finishes another manager''s task with no review');
select inloop_test.as_user('aman');
update public.tasks set status = 'done' where id = inloop_test.peer(3);
select inloop_test.ok((select status from public.tasks where id = inloop_test.peer(3)) = 'in_review'
    and inloop_test.rows(3, 'review') = array['meera:'] and inloop_test.rows(3, 'finished') = '{}',
  'work given from a level above still goes to the giver to approve');
select inloop_test.as_user('meera');
update public.tasks set status = 'done' where id = inloop_test.peer(3);
select inloop_test.ok(inloop_test.rows(3, 'approved') = array['aman:'] and inloop_test.rows(3, 'finished') = '{}',
  'and approving it tells the assignee, as before');

select inloop_test.as_user('arjun');
select public.create_task(inloop_test.peer(5), 'Board minutes', '', 'low', null, array[inloop_test.uid('nina')]);
select inloop_test.as_user('nina');
update public.tasks set status = 'done' where id = inloop_test.peer(5);
select inloop_test.ok((select status from public.tasks where id = inloop_test.peer(5)) = 'done'
    and inloop_test.rows(5, 'finished') = array['arjun:'] and inloop_test.rows(5, 'team_task') = '{}',
  'Top Management gives Top Management a task, finished with no review; no one above them to tell');
select public.create_task(inloop_test.peer(6), 'Salary sheet', '', 'low', null, array[inloop_test.uid('aman')], p_private => true);
select public.create_task(inloop_test.peer(7), 'Visitor log', '', 'low', null, array[inloop_test.uid('aman')]);
select inloop_test.ok(inloop_test.rows(6, 'team_task') = '{}' and inloop_test.rows(7, 'team_task') = array['sanjay:Aman'],
  'a private task tells no manager, who can''t see it; another Top manager''s task does');

select inloop_test.as_user('lata');
select public.create_task(inloop_test.peer(8), 'Desk move', '', 'low', null, array[inloop_test.uid('om')]);
select inloop_test.ok(inloop_test.rows(8, 'team_task') = '{}', 'a teammate''s task tells their manager nothing');
select inloop_test.as_user('om');
update public.tasks set status = 'in_review' where id = inloop_test.peer(8);
update public.tasks set status = 'done' where id = inloop_test.peer(8);
select inloop_test.ok((select status from public.tasks where id = inloop_test.peer(8)) = 'done'
    and (select array_agg(body order by created_at) from public.messages where task_id = inloop_test.peer(8) and kind = 'activity')
      = array['sent this for review', 'marked this done'],
  'same level, sent for review and then finished: it was marked done, not approved');

-- A manager sees the work their people give out (20261029120000_team_gives.sql): Lata is Kiran's.
select inloop_test.as_user('kiran');
select inloop_test.ok(exists (select 1 from public.tasks where id = inloop_test.peer(1))
    and exists (select 1 from public.task_list() where id = inloop_test.peer(1)),
  'a manager sees, in the list too, a task their person gave someone in another team');
select inloop_test.ok(not exists (select 1 from public.messages where task_id = inloop_test.peer(1)),
  'but not its chat');
select inloop_test.as_user('meera');
select inloop_test.ok(not exists (select 1 from public.tasks where id = inloop_test.peer(1)),
  'a manager outside that line doesn''t see it');
select inloop_test.as_user('lata');
select public.bin_task(inloop_test.peer(1));
select inloop_test.as_user('kiran');
select inloop_test.ok(not exists (select 1 from public.tasks where id = inloop_test.peer(1))
    and not exists (select 1 from public.task_list(true) where id = inloop_test.peer(1)),
  'nor, once it is binned, does their manager');

-- Where you're signed in (20261029100000_sessions.sql) ------------------------------------------------

-- Sign-ins as Supabase keeps them, by number: Meera on 1 (this laptop), 2 and 3, Sanjay on 4. Only these
-- are counted: a live database has real people's too.
reset role;
create function inloop_test.sess(p_n int) returns uuid language sql immutable as $$
  select ('70000000-0000-0000-0000-' || lpad(p_n::text, 12, '0'))::uuid $$;
-- Act as someone on one of those devices: the token carries its sign-in, as Supabase's do.
create function inloop_test.on_device(p_name text, p_n int) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', inloop_test.uid(p_name), 'session_id', inloop_test.sess(p_n))::text, true),
    set_config('role', 'authenticated', true) $$;
-- Which of the test sign-ins are left, e.g. '134'.
create function inloop_test.signed_in() returns text language sql stable as $$
  select coalesce(string_agg(right(id::text, 1), '' order by id), '') from auth.sessions where id::text like '70000000-%' $$;
-- Which test devices (31–35) still pop up, e.g. '2125'.
create function inloop_test.popping() returns text language sql stable as $$
  select coalesce(string_agg(right(endpoint, 2), '' order by endpoint), '') from public.push_subscriptions
  where endpoint like '%qa-device-3_' $$;

select inloop_test.ok(not has_function_privilege('anon', 'public.my_sessions()', 'execute')
  and not has_function_privilege('anon', 'public.session_alive()', 'execute')
  and not has_function_privilege('anon', 'public.end_session(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.end_other_sessions()', 'execute')
  and not has_function_privilege('authenticated', 'private.drop_signed_out_push(uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.end_other_sessions()', 'execute'),
  'visitors can see or end sign-ins');
insert into auth.sessions (id, user_id, created_at, updated_at, refreshed_at, user_agent, ip) values
  (inloop_test.sess(1), inloop_test.uid('meera'), now() - interval '8 days', now() - interval '8 days',
    (now() - interval '40 minutes') at time zone 'UTC', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0.0.0 Safari/537.36', '10.0.0.1'),
  (inloop_test.sess(2), inloop_test.uid('meera'), now() - interval '3 days', now() - interval '3 days',
    (now() - interval '5 minutes') at time zone 'UTC', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1', '10.0.0.2'),
  (inloop_test.sess(3), inloop_test.uid('meera'), now() - interval '20 days', now() - interval '6 days', null, null, null),
  (inloop_test.sess(4), inloop_test.uid('sanjay'), now() - interval '1 day', now() - interval '1 day', null, 'Firefox', null);

select inloop_test.on_device('meera', 1);
select inloop_test.ok((select string_agg(right(s.id::text, 1) || s.current::text, ' ' order by n)
    from public.my_sessions() with ordinality s(id, created_at, active_at, user_agent, current, name, n)
    where s.id::text like '70000000-%') = '1true 2false 3false',
  'someone''s sign-ins are someone else''s too, or this device isn''t first and marked, then the latest used');
select inloop_test.ok((select active_at = now() - interval '5 minutes' from public.my_sessions() where id = inloop_test.sess(2))
  and (select active_at = now() - interval '6 days' from public.my_sessions() where id = inloop_test.sess(3))
  and pg_get_function_result('public.my_sessions()'::regprocedure) not like '%ip %',
  'a sign-in''s last use is off, or its network address is shown');
select inloop_test.ok(public.session_alive(), 'a device still signed in reads as signed out');

-- Pop-ups: Meera's on devices 31 (this laptop), 32 (her phone) and 33 (saved before sign-ins were kept),
-- Sanjay's on 34.
select public.save_push(inloop_test.device(31), repeat('B', 87), repeat('a', 22));
select inloop_test.on_device('meera', 2);
select public.save_push(inloop_test.device(32), repeat('B', 87), repeat('a', 22));
select inloop_test.as_user('meera');
select public.save_push(inloop_test.device(33), repeat('B', 87), repeat('a', 22));
select inloop_test.on_device('sanjay', 4);
select public.save_push(inloop_test.device(34), repeat('B', 87), repeat('a', 22));
reset role;
select inloop_test.ok((select session_id = inloop_test.sess(2) from public.push_subscriptions where endpoint = inloop_test.device(32))
  and (select session_id is null from public.push_subscriptions where endpoint = inloop_test.device(33)),
  'a device''s pop-ups don''t keep the sign-in that turned them on');

select inloop_test.on_device('meera', 1);
select inloop_test.refused($$select public.end_session(inloop_test.sess(1))$$,
  'ending this device''s own sign-in from the list', 'That’s this device. Use Sign out to leave here.');
select public.end_session(inloop_test.sess(4)); -- Sanjay's: nothing happens
select public.end_session(inloop_test.sess(2)); -- her phone
reset role;
select inloop_test.ok(inloop_test.signed_in() = '134' and inloop_test.popping() = '3134',
  'ending a sign-in leaves it, or someone else''s, or its pop-ups and those of unknown devices, or ends this one''s');

select inloop_test.on_device('meera', 2); -- her phone, still holding its token
select inloop_test.ok(not public.session_alive(), 'a signed-out device reads as signed in');
select inloop_test.refused($$select public.save_push(inloop_test.device(32), repeat('B', 87), repeat('a', 22))$$,
  'a signed-out device turning its pop-ups back on', 'You were signed out on this device. Sign in again.');
select inloop_test.ok(not exists (select 1 from public.my_sessions() where id::text like '70000000-%' and current),
  'a signed-out device is marked as this one');
select inloop_test.on_device('sanjay', 4);
select inloop_test.ok((select count(*) from public.my_sessions() where id::text like '70000000-%') = 1,
  'Sanjay''s sign-ins aren''t his alone');
select public.end_other_sessions();
reset role;
select inloop_test.ok(inloop_test.signed_in() = '134', 'ending your other sign-ins with none ends someone else''s');

select inloop_test.on_device('meera', 1);
select public.save_push(inloop_test.device(35), repeat('B', 87), repeat('a', 22)); -- this laptop, in another browser
select public.end_other_sessions();
reset role;
select inloop_test.ok(inloop_test.signed_in() = '14' and inloop_test.popping() = '313435',
  'signing out everywhere else ends this device, keeps another''s, or keeps the pop-ups of the ended');
select inloop_test.as_user('meera'); -- a token without a sign-in in it
select inloop_test.refused($$select public.end_other_sessions()$$, 'ending every sign-in from a token without one', 'Sign in first.');
select inloop_test.ok(not public.session_alive(), 'a token without a sign-in reads as signed in');


-- Your own names for your devices (20261029130000_device_names.sql) ---------------------------------
-- Left from above: Meera on 1 (this laptop), Sanjay on 4. Meera signs in on 5 too.
reset role;
insert into auth.sessions (id, user_id, created_at, updated_at, user_agent) values (inloop_test.sess(5), inloop_test.uid('meera'),
  now() - interval '2 days', now() - interval '2 days', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0.0.0 Safari/537.36');
select inloop_test.ok(not has_function_privilege('anon', 'public.name_session(uuid, text)', 'execute')
  and has_function_privilege('authenticated', 'public.name_session(uuid, text)', 'execute'),
  'visitors can name devices, or people can''t');
select inloop_test.on_device('meera', 1);
select public.name_session(inloop_test.sess(1), '  Office   laptop ');
select public.name_session(inloop_test.sess(5), 'Home Mac');
select inloop_test.ok((select string_agg(right(id::text, 1) || ':' || coalesce(name, '-'), ' ' order by id)
    from public.my_sessions() where id::text like '70000000-%') = '1:Office laptop 5:Home Mac',
  'naming this device and another: each name on its own sign-in, its spaces tidied');
select inloop_test.refused(format($$select public.name_session(%L, 'Mine now')$$, inloop_test.sess(4)),
  'naming someone else''s device', 'That device isn’t signed in any more. Reload the page.');
select inloop_test.refused(format($$select public.name_session(%L, %L)$$, inloop_test.sess(5), repeat('x', 41)),
  'a device name past 40 characters', 'Give the device a name of up to 40 characters.');
select public.name_session(inloop_test.sess(5), '   ');
select inloop_test.ok((select name is null from public.my_sessions() where id = inloop_test.sess(5)),
  'an empty name keeps the old one, not the browser''s');
select public.name_session(inloop_test.sess(5), 'Home Mac');
select public.end_session(inloop_test.sess(5));
select public.name_session(inloop_test.sess(1), 'Office laptop');
reset role;
select inloop_test.ok(not exists (select 1 from private.session_names where session_id = inloop_test.sess(5)),
  'a signed-out device''s name stays behind after the next naming');
select inloop_test.on_device('sanjay', 4);
select inloop_test.ok((select name is null from public.my_sessions() where id = inloop_test.sess(4)),
  'someone else''s device names show on yours');

-- Rejoin (20261029140000_rejoin.sql) ----------------------------------------------------------------
-- Ravi and Priya were deactivated above; Ravi still has Meera, and Priya is given Ivy (gone too).
reset role;
set local request.jwt.claims = '';
update public.profiles set manager_id = inloop_test.uid('ivy') where id = inloop_test.uid('priya');
create table inloop_test.ravi_was as select level_id from public.profiles where id = inloop_test.uid('ravi');
grant select on inloop_test.ravi_was to authenticated;
select inloop_test.ok(not has_function_privilege('anon', 'public.reactivate_user(uuid)', 'execute'), 'visitors bring people back');
select inloop_test.as_user('meera');
select inloop_test.refused(format($$select public.reactivate_user(%L)$$, inloop_test.uid('ravi')),
  'a manager brings someone back', 'Only Top Management can bring people back.');
select inloop_test.as_user('arjun');
select inloop_test.refused(format($$select public.reactivate_user(%L)$$, inloop_test.uid('meera')),
  'bringing back someone active', 'This person isn’t deactivated.');
select public.reactivate_user(inloop_test.uid('ravi'));
select inloop_test.ok((select deactivated_at is null and manager_id = inloop_test.uid('meera') and level_id is not distinct from (select level_id from inloop_test.ravi_was)
    from public.profiles where id = inloop_test.uid('ravi')),
  'back on their layer under their manager, still active and above them');
select public.reactivate_user(inloop_test.uid('priya'));
select inloop_test.ok((select deactivated_at is null and manager_id is null and level_id is null and role = 'employee'
    from public.profiles where id = inloop_test.uid('priya')),
  'with their manager gone, not placed yet, keeping their role');
select inloop_test.ok(exists (select 1 from public.assignable_people() where id = inloop_test.uid('ravi')),
  'and they can be given tasks again');

-- Accessibility switches (20261029150000_features.sql) ---------------------------------------------
select inloop_test.ok(not has_function_privilege('anon', 'public.set_feature(text, boolean)', 'execute')
  and not has_function_privilege('anon', 'public.my_features()', 'execute'),
  'visitors read or change switches');
select inloop_test.as_user('meera');
select inloop_test.ok(public.my_features() = '{}', 'a switch starts on');
select public.set_feature('home_deadlines', true);
select public.set_feature('home_deadlines', true); -- again: still once
select inloop_test.ok(public.my_features() = '{"home_deadlines": true}', 'turning a switch on doesn''t keep it on your account');
select inloop_test.refused($$select public.set_feature('admin', true)$$, 'turning on a switch Inlooop doesn''t have',
  'That setting isn’t one Inlooop has.');
select inloop_test.as_user('sanjay');
select inloop_test.ok(public.my_features() = '{}', 'someone else''s switches show as yours');
select inloop_test.refused($$select features from public.profiles where id = inloop_test.uid('meera')$$,
  'reading someone else''s switches straight from the table');
select inloop_test.as_user('meera');
select public.set_feature('home_deadlines', false);
select inloop_test.ok(public.my_features() = '{}', 'turning a switch off leaves it on');

-- The Ranking's batch read (20261029160000_rank_batch.sql) -----------------------------------------
select inloop_test.ok(not has_function_privilege('anon', 'public.person_kpis_many(uuid[], date, date)', 'execute'),
  'visitors read the ranking');
select inloop_test.as_user('arjun');
select inloop_test.ok((select count(*) from jsonb_object_keys(public.person_kpis_many(
      array[inloop_test.uid('meera'), inloop_test.uid('sanjay'), inloop_test.uid('meera')], inloop_test.today() - 89, inloop_test.today()))) = 2
    and public.person_kpis_many(array[inloop_test.uid('meera')], inloop_test.today() - 89, inloop_test.today())
      -> inloop_test.uid('meera')::text = public.person_kpis(inloop_test.uid('meera'), inloop_test.today() - 89, inloop_test.today()),
  'the batch read isn''t each person''s KPI read, once each');
select inloop_test.refused(format($$select public.person_kpis_many(%L::uuid[], %L, %L)$$,
    (select array_agg(gen_random_uuid()) from generate_series(1, 101)), inloop_test.today() - 89, inloop_test.today()),
  'a batch of more than 100 people', 'Ask for at most 100 people at a time.');
select inloop_test.as_user('meera');
select inloop_test.refused(format($$select public.person_kpis_many(array[%L]::uuid[], %L, %L)$$,
    inloop_test.uid('lata'), inloop_test.today() - 89, inloop_test.today()),
  'a manager reads the ranking', 'The ranking is for Top Management.');


-- Password codes (20261029170000_password_codes.sql) -----------------------------------------------
reset role;
select inloop_test.ok(not has_function_privilege('authenticated', 'public.save_password_code(uuid, text, text)', 'execute')
    and not has_function_privilege('anon', 'public.check_password_code(uuid, text, text)', 'execute')
    and not has_function_privilege('authenticated', 'public.end_password_code(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.end_all_sessions(uuid)', 'execute')
    and has_function_privilege('service_role', 'public.save_password_code(uuid, text, text)', 'execute')
    and has_function_privilege('service_role', 'public.end_all_sessions(uuid)', 'execute'),
  'someone signed in or a visitor makes, checks or ends password codes, or signs people out');
select inloop_test.ok(not has_function_privilege('anon', 'public.check_my_password(text)', 'execute')
    and has_function_privilege('authenticated', 'public.check_my_password(text)', 'execute'),
  'the current-password check is open to the wrong people');
select inloop_test.ok(not has_table_privilege('authenticated', 'private.password_codes', 'select')
    and not has_table_privilege('authenticated', 'private.password_checks', 'select'),
  'someone signed in reads the password codes');

create function inloop_test.h(p_code text) returns text language sql as $$
  select encode(extensions.digest(inloop_test.uid('meera')::text || ':' || p_code, 'sha256'), 'hex') $$;
create function inloop_test.code(p_kind text, p_code text) returns text language sql as $$
  select public.check_password_code(inloop_test.uid('meera'), p_kind, inloop_test.h(p_code)) $$;
select inloop_test.ok(public.save_password_code(inloop_test.uid('meera'), 'reset', inloop_test.h('482913')) = 'ok', 'a first code isn''t kept');
select inloop_test.ok(public.save_password_code(inloop_test.uid('meera'), 'reset', inloop_test.h('111111')) = 'wait',
  'a second code within a minute is kept');
select inloop_test.ok(inloop_test.code('reset', '482913') = 'ok', 'the code that was sent doesn''t work');
select inloop_test.ok(inloop_test.code('change', '482913') = 'none', 'a Forgot password code works in Profile');
select inloop_test.ok(inloop_test.code('reset', '482913') = 'ok', 'checking a code uses it up before the password is saved');
select inloop_test.ok(inloop_test.code('reset', '000001') = 'wrong', 'a wrong code works (1)');
select inloop_test.ok(inloop_test.code('reset', '000002') = 'wrong', 'a wrong code works (2)');
select inloop_test.ok(inloop_test.code('reset', '000003') = 'wrong', 'a wrong code works (3)');
select inloop_test.ok(inloop_test.code('reset', '000004') = 'wrong', 'a wrong code works (4)');
select inloop_test.ok(inloop_test.code('reset', '000005') = 'tries', 'the fifth wrong try doesn''t stop the code');
select inloop_test.ok(inloop_test.code('reset', '482913') = 'tries', 'the right code still works after five wrong tries');
update private.password_codes set sent_at = now() - interval '2 minutes' where user_id = inloop_test.uid('meera');
select inloop_test.ok(public.save_password_code(inloop_test.uid('meera'), 'reset', inloop_test.h('654321')) = 'ok',
  'a new code a minute later isn''t kept');
select inloop_test.ok(inloop_test.code('reset', '482913') = 'wrong', 'the old code still works after a new one');
select inloop_test.ok(inloop_test.code('reset', '654321') = 'ok', 'the new code doesn''t work, or the wrong tries carried over');
update private.password_codes set expires_at = now() - interval '1 second' where user_id = inloop_test.uid('meera') and kind = 'reset';
select inloop_test.ok(inloop_test.code('reset', '654321') = 'expired', 'a code works after its 10 minutes');
-- Kept apart by kind (20261029190000_password_codes_apart.sql): Forgot password, which anyone can ask
-- for, can't replace or use up a code asked for in Profile.
update private.password_codes set sent_at = now() - interval '2 minutes', hour_sends = 5 where user_id = inloop_test.uid('meera') and kind = 'reset';
select inloop_test.ok(public.save_password_code(inloop_test.uid('meera'), 'reset', inloop_test.h('222222')) = 'limit',
  'a sixth code within the hour is kept');
select inloop_test.ok(public.save_password_code(inloop_test.uid('meera'), 'change', inloop_test.h('777777')) = 'ok',
  'Forgot password codes use up the hour''s codes in Profile');
update private.password_codes set hour_start = now() - interval '61 minutes' where user_id = inloop_test.uid('meera') and kind = 'reset';
select inloop_test.ok(public.save_password_code(inloop_test.uid('meera'), 'reset', inloop_test.h('222222')) = 'ok',
  'a code after the hour is up isn''t kept');
select inloop_test.ok((select hour_sends from private.password_codes where user_id = inloop_test.uid('meera') and kind = 'reset') = 1,
  'the hourly count doesn''t start again after an hour');
select inloop_test.ok(inloop_test.code('change', '777777') = 'ok', 'a Forgot password code replaced the code asked for in Profile');
select inloop_test.ok(inloop_test.code('reset', '777777') = 'wrong', 'a Profile code works on the sign-in page');
-- 10 wrong codes in a day stop them, whatever new codes come: 6 wrong so far today, and that one.
select inloop_test.ok(inloop_test.code('reset', '000006') = 'wrong', 'a wrong code works (8)');
select inloop_test.ok(inloop_test.code('reset', '000007') = 'wrong', 'a wrong code works (9)');
select inloop_test.ok(inloop_test.code('reset', '000008') = 'day', 'the tenth wrong code of the day doesn''t stop the codes');
select inloop_test.ok(inloop_test.code('reset', '222222') = 'day', 'the right code works after 10 wrong ones in a day');
update private.password_codes set sent_at = now() - interval '2 minutes' where user_id = inloop_test.uid('meera') and kind = 'reset';
select inloop_test.ok(public.save_password_code(inloop_test.uid('meera'), 'reset', inloop_test.h('333333')) = 'limit',
  'a new code comes after 10 wrong ones in a day');
select inloop_test.ok(inloop_test.code('change', '777777') = 'ok', 'wrong Forgot password codes stop the codes in Profile');
update private.password_codes set day_start = now() - interval '25 hours' where user_id = inloop_test.uid('meera') and kind = 'reset';
select inloop_test.ok(public.save_password_code(inloop_test.uid('meera'), 'reset', inloop_test.h('333333')) = 'ok',
  'the codes stay stopped after the day is out');
select inloop_test.ok(inloop_test.code('reset', '333333') = 'ok', 'a code doesn''t work the day after');
-- A code whose email failed is cancelled (20261030100000_password_code_cancel.sql): no wait, counts kept.
select inloop_test.ok(not has_function_privilege('authenticated', 'public.cancel_password_code(uuid, text)', 'execute'),
  'someone signed in cancels password codes');
update private.password_codes set day_fails = 3, sent_at = now() where user_id = inloop_test.uid('meera') and kind = 'reset';
select public.cancel_password_code(inloop_test.uid('meera'), 'reset');
select inloop_test.ok(inloop_test.code('reset', '333333') = 'expired', 'a cancelled code still works');
select inloop_test.ok((select day_fails = 3 and hour_sends >= 1 from private.password_codes where user_id = inloop_test.uid('meera') and kind = 'reset'),
  'cancelling a code wipes its counts');
select inloop_test.ok(inloop_test.code('change', '777777') = 'ok', 'cancelling a Forgot password code touches the Profile one');
select inloop_test.ok(public.save_password_code(inloop_test.uid('meera'), 'reset', inloop_test.h('333333')) = 'ok',
  'after a cancelled code, asking again has to wait a minute');
select public.end_password_code(inloop_test.uid('meera'));
select inloop_test.ok(inloop_test.code('reset', '333333') = 'none', 'a used code works again');
select inloop_test.ok(inloop_test.code('change', '777777') = 'none', 'a used code leaves the other kind waiting');
select inloop_test.ok(public.save_password_code(
    (select id from public.profiles where id in (select id from inloop_test.people) and deactivated_at is not null limit 1),
    'reset', inloop_test.h('333333')) = 'none',
  'someone deactivated gets a code');
select inloop_test.refused($$select public.save_password_code(inloop_test.uid('meera'), 'reset', 'not a hash')$$,
  'a code that isn''t a hash', 'That isn’t a code Inlooop makes.');

insert into auth.sessions (id, user_id, created_at) values
  (gen_random_uuid(), inloop_test.uid('meera'), now()), (gen_random_uuid(), inloop_test.uid('meera'), now());
select public.end_all_sessions(inloop_test.uid('meera'));
select inloop_test.ok((select count(*) from auth.sessions where user_id = inloop_test.uid('meera')) = 0,
  'signing someone out everywhere left a device signed in');
-- The sign-in service had already signed them out (20261029180000_password_push.sql): their pop-ups go anyway.
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, session_id)
  values (inloop_test.uid('meera'), 'https://fcm.googleapis.com/fcm/send/gone', repeat('B', 87), repeat('a', 22), gen_random_uuid());
select public.end_all_sessions(inloop_test.uid('meera'));
select inloop_test.ok(not exists (select 1 from public.push_subscriptions where endpoint = 'https://fcm.googleapis.com/fcm/send/gone'),
  'a device signed out by the sign-in service keeps its pop-ups');
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, session_id)
  values (inloop_test.uid('meera'), 'https://fcm.googleapis.com/fcm/send/gone2', repeat('B', 87), repeat('a', 22), gen_random_uuid());
select public.forget_signed_out_devices(inloop_test.uid('meera'));
select inloop_test.ok(not exists (select 1 from public.push_subscriptions where endpoint = 'https://fcm.googleapis.com/fcm/send/gone2')
    and not has_function_privilege('authenticated', 'public.forget_signed_out_devices(uuid)', 'execute'),
  'a password change in Profile leaves signed-out devices'' pop-ups, or anyone signed in can clear them');

update auth.users set encrypted_password = extensions.crypt('the right one', extensions.gen_salt('bf')) where id = inloop_test.uid('meera');
update auth.users set encrypted_password = '' where id = inloop_test.uid('sanjay');
select inloop_test.as_user('meera');
select inloop_test.ok(public.check_my_password('the right one') = 'ok', 'the right current password is refused');
select inloop_test.ok(public.check_my_password('nope') = 'wrong', 'a wrong current password passes (1)');
select inloop_test.ok(public.check_my_password('nope') = 'wrong', 'a wrong current password passes (2)');
select inloop_test.ok(public.check_my_password('nope') = 'wrong', 'a wrong current password passes (3)');
select inloop_test.ok(public.check_my_password('nope') = 'wrong', 'a wrong current password passes (4)');
select inloop_test.ok(public.check_my_password('nope') = 'wrong', 'a wrong current password passes (5)');
select inloop_test.ok(public.check_my_password('the right one') = 'locked', 'five wrong current passwords don''t pause the checks');
reset role;
update private.password_checks set since = now() - interval '16 minutes' where user_id = inloop_test.uid('meera');
select inloop_test.as_user('meera');
select inloop_test.ok(public.check_my_password('the right one') = 'ok', 'the pause doesn''t end after 15 minutes');
select inloop_test.as_user('sanjay');
select inloop_test.ok(public.check_my_password('') = 'wrong', 'an empty password matches an account without one');


-- The owner deletes anyone's task (20261030110000_owner_bins.sql) ---------------------------------
reset role;
insert into public.tasks (id, title, created_by) values
  (inloop_test.qa(40), 'Binned by the owner', inloop_test.uid('meera')),
  (inloop_test.qa(41), 'Not Nina''s', inloop_test.uid('meera')),
  (inloop_test.qa(42), 'Arjun''s own', inloop_test.uid('arjun'));
select inloop_test.as_user('nina'); -- Top Management, not the owner
select inloop_test.refused(format($$select public.bin_task(%L)$$, inloop_test.qa(41)),
  'Top Management, not the owner, deletes someone else''s task', 'Only the person who created this task, or the owner, can delete it.');
select inloop_test.as_user('arjun'); -- the owner
select public.bin_task(inloop_test.qa(40));
select public.bin_task(inloop_test.qa(42));
reset role;
select inloop_test.ok((select deleted_at is not null from public.tasks where id = inloop_test.qa(40)), 'the owner can''t delete someone else''s task');
select inloop_test.ok((select count(*) from public.notifications where task_id = inloop_test.qa(40) and kind = 'binned'
    and user_id = inloop_test.uid('meera') and actor_id = inloop_test.uid('arjun')) = 1,
  'the creator isn''t told the owner moved their task to the bin');
select inloop_test.ok(not exists (select 1 from public.notifications where task_id = inloop_test.qa(42) and kind = 'binned'),
  'the owner is told about binning his own task');
select inloop_test.ok(exists (select 1 from private.task_events where task_id = inloop_test.qa(40) and kind = 'binned' and actor_id = inloop_test.uid('arjun')),
  'the task''s history doesn''t say the owner binned it');
select inloop_test.as_user('meera');
select inloop_test.ok(exists (select 1 from jsonb_array_elements(public.my_notifications() -> 'items') i
    where i ->> 'kind' = 'binned' and i -> 'task' ->> 'id' = inloop_test.qa(40)::text and i -> 'task' ->> 'title' = 'Binned by the owner'),
  'the creator''s bell leaves out the notice about their binned task');
-- Once the task is no longer theirs, the notice no longer names it (20261030120000_binned_notice_own.sql).
reset role;
update public.tasks set created_by = inloop_test.uid('arjun') where id = inloop_test.qa(40);
select inloop_test.as_user('meera');
select inloop_test.ok(not exists (select 1 from jsonb_array_elements(public.my_notifications() -> 'items') i
    where i ->> 'kind' = 'binned' and i -> 'task' ->> 'id' = inloop_test.qa(40)::text),
  'a bin notice names a task that is no longer yours');
reset role;
update public.tasks set created_by = inloop_test.uid('meera') where id = inloop_test.qa(40);
select inloop_test.as_user('arjun');
select inloop_test.refused(format($$select public.bin_task(%L)$$, inloop_test.qa(40)),
  'binning a task twice', 'This task is already in the bin.');
select public.restore_task(inloop_test.qa(40));
reset role;
select inloop_test.ok((select deleted_at is null from public.tasks where id = inloop_test.qa(40)), 'the owner can''t restore it');

reset role;
\o

\echo All checks passed
rollback;
