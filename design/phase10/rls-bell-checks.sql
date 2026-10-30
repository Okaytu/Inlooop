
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
select inloop_test.as_user('meera');
select public.edit_message((select id from public.messages where task_id = inloop_test.b() and body like 'Add the freight%'),
  'Add Vendor B''s freight quote.');
select inloop_test.as_user('priya');
select inloop_test.ok(inloop_test.bell_row(inloop_test.b(), 'reopened')->>'preview' = 'Add Vendor B''s freight quote.',
  'the reason in the bell follows an edit');
select inloop_test.as_user('meera');
select public.delete_message((select id from public.messages where task_id = inloop_test.b() and body like 'Add Vendor B%'));
select inloop_test.as_user('priya');
select inloop_test.ok((select r is not null and r->>'preview' is null from inloop_test.bell_row(inloop_test.b(), 'reopened') r),
  'a deleted reason leaves "reopened" without it');
reset role; -- everyone's rows
select inloop_test.ok(not exists (select 1 from public.notifications where preview like '%Vendor B%'),
  'and no one''s bell keeps its text');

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
