-- Takes the test company's data out, found by its email domain (@seed.inloop.test). One transaction,
-- nobody signed in (so no "removed" lines in any chat). Real people's rows stay as they are.
--   1. Lists any real person who reports to a test person (they get no manager once the accounts go;
--      the owner places them again). Nothing about them is changed here.
--   2. Deletes the tasks test people created, with everything on them (people, chat, files, reads,
--      bell, stars, checklist, time, history).
--   3. Removes what test people left on other tasks (their places on them, messages, files, time, reads,
--      stars, checklist items they had), their bell rows, devices and department places, then the
--      departments only test people were in.
--   4. Resets the test people's leave and deactivation, so the same seed can load again.
-- Files in Storage first (node --env-file=.env.local design/seed/accounts.ts files); the accounts stay
-- until accounts.ts down. Live: run at a quiet hour (deletes reach every open tab).
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';
set local request.jwt.claims = '';
create temp table cleanup_people on commit drop as
  select id from public.profiles where email ~* '@seed\.inloop\.test$';

do $$
declare
  r record;
begin
  for r in select p.full_name, p.email, m.full_name as boss from public.profiles p join public.profiles m on m.id = p.manager_id
    where p.id not in (select id from cleanup_people) and m.id in (select id from cleanup_people)
  loop
    raise warning 'Real person % (%) reports to test person %: place them again in the org chart.', r.full_name, r.email, r.boss;
  end loop;
end $$;

create temp table cleanup_depts on commit drop as
  select department_id as id from public.department_members group by department_id
  having bool_and(user_id in (select id from cleanup_people));
create temp table cleanup_counts on commit drop as select
  (select count(*) from public.tasks where created_by in (select id from cleanup_people)) as tasks,
  (select count(*) from public.messages m join public.tasks t on t.id = m.task_id where t.created_by in (select id from cleanup_people)) as messages;

delete from public.tasks where created_by in (select id from cleanup_people);

delete from public.task_assignees where user_id in (select id from cleanup_people);
delete from public.messages where sender_id in (select id from cleanup_people);
delete from public.attachments where uploaded_by in (select id from cleanup_people);
delete from public.time_entries where user_id in (select id from cleanup_people);
delete from public.task_reads where user_id in (select id from cleanup_people);
delete from public.task_stars where user_id in (select id from cleanup_people);
update public.checklist_items set assignee_id = null where assignee_id in (select id from cleanup_people);
delete from public.notifications where user_id in (select id from cleanup_people);
delete from public.push_subscriptions where user_id in (select id from cleanup_people);
delete from public.department_members where user_id in (select id from cleanup_people);
delete from public.departments d where d.id in (select id from cleanup_depts)
  and not exists (select 1 from public.department_members m where m.department_id = d.id);
update public.profiles set deactivated_at = null, away_until = null
where id in (select id from cleanup_people) and (deactivated_at is not null or away_until is not null);

do $$
begin
  raise notice 'Cleanup: % test tasks (% messages on them) and % departments removed; % test accounts kept (accounts.ts down removes them).',
    (select tasks from cleanup_counts), (select messages from cleanup_counts), (select count(*) from cleanup_depts), (select count(*) from cleanup_people);
end $$;
commit;
