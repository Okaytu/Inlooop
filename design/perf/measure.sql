-- Timings of the app's reads, signed in as each kind of person the way supabase/tests/rls.sql does
-- (request.jwt.claims and role authenticated), on a database made by design/perf/build.sh:
--   psql -d h5 -f design/perf/measure.sql            (perf.timings, one row per read and person)
-- Each read: one warm-up, then 5 runs of EXPLAIN (ANALYZE, BUFFERS); the median and the fastest.
\set ON_ERROR_STOP on
\set QUIET on
create schema if not exists perf;

-- Who reads: Top Management, the manager who gives out the most work (her team two levels deep since
-- load.sql's Team leads layer), a team lead, the employee with the most tasks; whose KPI page each opens.
create table if not exists perf.persona (key text primary key, email text not null, kpi_of text);
insert into perf.persona values
  ('tm', 'sunita.menon@seed.inloop.test', 'pooja.malhotra@seed.inloop.test'),
  ('mgr', 'pooja.malhotra@seed.inloop.test', 'ayesha.khan@seed.inloop.test'),
  ('lead', 'ankit.bansal@seed.inloop.test', 'megha.saxena@seed.inloop.test'),
  ('emp', 'manoj.tiwari@seed.inloop.test', null)
on conflict (key) do nothing;

-- A long chat: one open task of Pooja's with Ankit and Siddharth on it, 2,000 lines over a year (one in
-- ten an activity line, 5% replies, 4% with a file, 1% voice notes), each read by all three. Written
-- straight into the tables with triggers off, so no bell rows. Its id keeps the 5eed prefix.
create or replace function perf.long_chat(p_n int default 2000) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_task uuid := '5eedc0de-0000-4000-8000-000000000001';
  v_people uuid[] := array(select id from public.profiles
    where email in ('pooja.malhotra@seed.inloop.test', 'ankit.bansal@seed.inloop.test', 'siddharth.pillai@seed.inloop.test') order by email);
  v_owner uuid := (select id from public.profiles where email = 'pooja.malhotra@seed.inloop.test');
begin
  if exists (select 1 from public.tasks where id = v_task) then
    return v_task;
  end if;
  perform set_config('session_replication_role', 'replica', true);
  insert into public.tasks (id, title, description, priority, status, due_date, created_by, created_at, updated_at)
  values (v_task, 'Monthly pipeline review – running thread', 'One thread for every month''s review.', 'high', 'in_progress',
    (now() at time zone 'Asia/Kolkata')::date + 6, v_owner, now() - interval '366 days', now() - interval '1 hour');
  insert into public.task_assignees (task_id, user_id, acknowledged_at, created_at)
  select v_task, p, now() - interval '365 days', now() - interval '366 days' from unnest(v_people) p where p <> v_owner;
  insert into public.messages (id, task_id, sender_id, kind, body, reply_to_id, created_at)
  select md5('long' || g)::uuid, v_task, v_people[1 + g % 3], case when g % 10 = 0 then 'activity' else 'text' end,
    case when g % 10 = 0 then 'changed the status to In progress'
      else 'Line ' || g || ': GSTR-2B for the month matched except ' || (g % 17) || ' invoices; following up with the vendors today.' end,
    case when g % 20 = 7 and g > 20 then md5('long' || (g - 6))::uuid end,
    now() - interval '365 days' + (g * interval '365 days') / (p_n + 1)
  from generate_series(1, p_n) g;
  insert into public.attachments (task_id, message_id, uploaded_by, file_name, file_path, mime_type, size, duration_ms, created_at)
  select v_task, md5('long' || g)::uuid, v_people[1 + g % 3],
    case when g % 100 = 3 then 'voice.webm' else 'working-' || g || '.xlsx' end,
    v_task || '/' || md5('file' || g)::uuid || '/working-' || g || '.xlsx',
    case when g % 100 = 3 then 'audio/webm' else 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' end,
    10000 + g, case when g % 100 = 3 then 15000 end,
    now() - interval '365 days' + (g * interval '365 days') / (p_n + 1)
  from generate_series(1, p_n) g where g % 25 = 3 and g % 10 <> 0;
  insert into public.task_reads (task_id, user_id, last_read_at) select v_task, p, now() - interval '2 hours' from unnest(v_people) p;
  perform set_config('session_replication_role', 'origin', true);
  return v_task;
end $$;

create table if not exists perf.timings (
  db text, persona text, call text, rows bigint, median_ms numeric, min_ms numeric, shared_hit bigint, shared_read bigint,
  at timestamptz default now()
);

-- One read as one person: n runs after a warm-up.
create or replace function perf.time(p_email text, p_sql text, p_n int default 5)
returns table (rows bigint, median_ms numeric, min_ms numeric, shared_hit bigint, shared_read bigint)
language plpgsql set search_path = '' as $$
declare
  v_plan json;
  v_ms numeric[] := '{}';
  v_rows bigint;
  v_hit bigint;
  v_read bigint;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', (select id from public.profiles where email = p_email))::text, true);
  perform set_config('role', 'authenticated', true);
  for i in 0 .. p_n loop
    execute 'explain (analyze, buffers, format json) ' || p_sql into v_plan;
    if i > 0 then
      v_ms := v_ms || (v_plan -> 0 ->> 'Execution Time')::numeric;
    end if;
  end loop;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  v_rows := (v_plan -> 0 -> 'Plan' ->> 'Actual Rows')::bigint;
  v_hit := (v_plan -> 0 -> 'Plan' ->> 'Shared Hit Blocks')::bigint;
  v_read := (v_plan -> 0 -> 'Plan' ->> 'Shared Read Blocks')::bigint;
  return query select v_rows, round((select percentile_cont(0.5) within group (order by x) from unnest(v_ms) x)::numeric, 1),
    round((select min(x) from unnest(v_ms) x), 1), v_hit, v_read;
end $$;

-- Every read, as whom: persona key, email, a name for the read, its SQL.
create or replace function perf.calls()
returns table (persona text, email text, call text, sql text)
language plpgsql stable set search_path = '' as $$
#variable_conflict use_column
declare
  r record;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_chat uuid := '5eedc0de-0000-4000-8000-000000000001';
begin
  for r in select p.key, p.email, (select id from public.profiles where email = p.kpi_of) as kpi_of from perf.persona p order by p.key loop
    return query
      select r.key, r.email, v.call, v.sql from (values
        ('task_list', 'select * from public.task_list()', true),
        ('task_list bin', 'select * from public.task_list(true)', r.key = 'tm'),
        ('team_overview', 'select * from public.team_overview()', r.key <> 'emp'),
        ('team_dashboard', 'select public.team_dashboard()', r.key <> 'emp'),
        ('person_kpis 90d', format('select public.person_kpis(%L, %L, %L)', r.kpi_of, v_today - 89, v_today), r.kpi_of is not null),
        ('person_kpis 12m', format('select public.person_kpis(%L, %L, %L)', r.kpi_of, (v_today - interval '12 months')::date + 1, v_today),
          r.kpi_of is not null),
        ('task_thread long', format('select public.task_thread(%L)', v_chat), r.key = 'mgr'),
        ('task_time long', format('select public.task_time(%L)', v_chat), r.key = 'mgr'),
        ('people', 'select * from public.people()', r.key in ('tm', 'mgr')),
        ('assignable_people', 'select * from public.assignable_people()', true),
        ('my_team', 'select public.my_team()', true),
        ('my_notifications', 'select public.my_notifications()', true)
      ) v (call, sql, wanted) where v.wanted;
  end loop;
end $$;

-- One read (by persona and name) into perf.timings, as db p_db.
create or replace function perf.run_one(p_db text, p_persona text, p_call text, p_n int default 5) returns void
language sql set search_path = '' as $$
  insert into perf.timings (db, persona, call, rows, median_ms, min_ms, shared_hit, shared_read)
  select p_db, c.persona, c.call, t.* from perf.calls() c cross join lateral perf.time(c.email, c.sql, p_n) t
  where c.persona = p_persona and c.call = p_call
$$;

-- Every read for every person, into perf.timings (as db p_db).
create or replace function perf.run_all(p_db text, p_n int default 5) returns void
language plpgsql set search_path = '' as $$
declare
  c record;
begin
  perform perf.long_chat();
  for c in select persona, call from perf.calls() loop
    perform perf.run_one(p_db, c.persona, c.call, p_n);
  end loop;
end $$;
