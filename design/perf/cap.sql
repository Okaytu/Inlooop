-- What the task list's 500-row cap hides from each reader (task_list: every open task, then the latest
-- finished, 500 in all; newest 500 by created_at before 20261027140000_speed.sql):
-- open work (the list's whole point), work done in the last 7 days (still shown in the list), and the
-- older done work the Done filter, the calendar and the top bar's search can then no longer find.
\set QUIET on
create temp table cap (who text, visible int, open int, open_hidden int, done7_hidden int, hidden int, oldest_open_hidden date, reaches_back date);
do $$
declare
  r record;
begin
  for r in select key, email from perf.persona loop
    perform set_config('request.jwt.claims', json_build_object('sub', (select id from public.profiles where email = r.email))::text, true);
    perform set_config('role', 'authenticated', true);
    create temp table l on commit drop as select id, created_at from public.task_list();
    create temp table v on commit drop as select t.* from public.tasks t where t.deleted_at is null;
    perform set_config('role', 'none', true);
    insert into cap select r.key, count(*), count(*) filter (where v.status <> 'done'),
      count(*) filter (where v.status <> 'done' and l.id is null),
      count(*) filter (where v.status = 'done' and v.completed_at > now() - interval '7 days' and l.id is null),
      count(*) filter (where l.id is null),
      (min(v.created_at) filter (where v.status <> 'done' and l.id is null) at time zone 'Asia/Kolkata')::date,
      ((select min(created_at) from l) at time zone 'Asia/Kolkata')::date
    from v left join l using (id);
    drop table l;
    drop table v;
  end loop;
end $$;
\set QUIET off
select current_database() as db, * from cap order by who;
