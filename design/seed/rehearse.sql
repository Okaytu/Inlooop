-- The test company's rehearsal, on the throwaway local database only (design/phase10/pg-harness):
--   node design/seed/seed.ts
--   EXTRA=design/seed/rehearse.sql SKIP_RLS=1 bash design/phase10/pg-harness/run.sh
-- Stand-ins for live's real people (same layers, owner and devices), a push setup whose calls are
-- counted, then the 50 accounts and the load (out/), then checks; then cleanup.sql and a second load,
-- to prove the reseed path. Stops at the first failure.
\set ON_ERROR_STOP on
\set QUIET on
\pset footer off
\timing off

-- Push: pg_net's call, counted instead of sent. push_notify finds the net schema and posts here.
create schema net;
create table net.calls (id bigserial primary key, url text, body jsonb, at timestamptz not null default clock_timestamp());
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}',
  timeout_milliseconds int default 5000) returns bigint language sql as
  $$ insert into net.calls (url, body) values (url, body) returning id $$;
insert into private.push_settings values (true, 'https://inloop.example/api/push/send', repeat('s', 40));
\o /dev/null

-- The real people, as on live: Nit (the owner, in the centre, 3 devices), Varun (Top management, 1
-- device), Parth and Neet (Lower management, a device each), and a few real tasks among them.
create table public.rehearsal_real (id uuid primary key, email text, name text, devices int);
insert into public.rehearsal_real values
  ('0ea10000-0000-4000-a000-000000000001', 'nit.gami@real.example', 'Nit Gami', 3),
  ('0ea10000-0000-4000-a000-000000000002', 'varun@real.example', 'Varun', 1),
  ('0ea10000-0000-4000-a000-000000000003', 'parth.gami@real.example', 'Parth Gami', 1),
  ('0ea10000-0000-4000-a000-000000000004', 'neet.gami@real.example', 'Neet gami', 1);
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select id, email, jsonb_build_object('full_name', name), now() from public.rehearsal_real;
update public.profiles set level_id = (select id from public.levels where position = 0), is_owner = (email like 'nit.%')
where email in ('nit.gami@real.example', 'varun@real.example');
update public.profiles set level_id = (select id from public.levels where position = 2), manager_id = '0ea10000-0000-4000-a000-000000000001'
where email in ('parth.gami@real.example', 'neet.gami@real.example');
insert into public.push_subscriptions (endpoint, user_id, p256dh, auth)
select 'https://fcm.googleapis.com/fcm/send/real-' || r.name || '-' || g, r.id, repeat('B', 87), repeat('a', 22)
from public.rehearsal_real r cross join lateral generate_series(1, r.devices) g;
select set_config('request.jwt.claims', json_build_object('sub', '0ea10000-0000-4000-a000-000000000001')::text, false);
set role authenticated;
select public.create_task('0ea1aaaa-0000-4000-a000-000000000001', 'Real: Q3 plan for the board', '', 'high', current_date + 5,
  array['0ea10000-0000-4000-a000-000000000003'::uuid]);
select public.create_task('0ea1aaaa-0000-4000-a000-000000000002', 'Real: vendor list for Diwali gifts', '', 'medium', current_date + 9,
  array['0ea10000-0000-4000-a000-000000000004'::uuid]);
select set_config('request.jwt.claims', json_build_object('sub', '0ea10000-0000-4000-a000-000000000002')::text, false);
select public.create_task('0ea1aaaa-0000-4000-a000-000000000003', 'Real: Varun''s own follow-ups', '', 'low', null,
  array['0ea10000-0000-4000-a000-000000000002'::uuid]);
reset role;
select set_config('request.jwt.claims', '', false);
create table public.rehearsal_before as select
  (select count(*) from net.calls) as calls,
  (select count(*) from public.notifications where user_id in (select id from public.rehearsal_real)) as real_bell,
  (select md5(string_agg(concat_ws('|', n.id, n.kind, n.count, n.read_at, n.created_at), ',' order by n.id))
   from public.notifications n where user_id in (select id from public.rehearsal_real)) as real_bell_md5;
\o
\echo 'stand-ins for the 4 real people ready (owner, layers, 6 devices, 3 real tasks)'

-- The load ---------------------------------------------------------------------------------------------
\echo 'loading the test company (first time)'
\ir out/local-accounts.sql
select extract(epoch from clock_timestamp()) as t0 \gset
\ir out/seed.sql
select round((extract(epoch from clock_timestamp()) - :t0)::numeric, 1) as load_seconds \gset
\echo 'load took' :load_seconds 's'

-- Checks -----------------------------------------------------------------------------------------------
create function pg_temp.as_user(p_email text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', (select id from public.profiles where email = p_email))::text, false),
    set_config('role', 'authenticated', false) $$;
create function pg_temp.signed_out() returns void language sql as $$
  select set_config('role', 'none', false), set_config('request.jwt.claims', '', false) $$;
create function pg_temp.ok(p_check boolean, p_what text) returns void language plpgsql as $$
begin
  if p_check is not true then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok: %', p_what;
end $$;
\set QUIET on
\o /dev/null
select pg_temp.ok((select count(*) from net.calls) = (select calls from public.rehearsal_before),
  format('no pop-up calls during the load (%s before, %s after)', (select calls from public.rehearsal_before), (select count(*) from net.calls)));
select pg_temp.ok((select count(*) from public.notifications where user_id in (select id from public.rehearsal_real)) = (select real_bell from public.rehearsal_before)
  and (select md5(string_agg(concat_ws('|', n.id, n.kind, n.count, n.read_at, n.created_at), ',' order by n.id))
   from public.notifications n where user_id in (select id from public.rehearsal_real)) = (select real_bell_md5 from public.rehearsal_before),
  'the real people''s bells are exactly as before');
select pg_temp.ok(not exists (select 1 from public.task_assignees a join public.tasks t on t.id = a.task_id
    where t.id::text like '5eed%' and a.user_id in (select id from public.rehearsal_real))
  and not exists (select 1 from public.tasks where id::text like '5eed%' and created_by in (select id from public.rehearsal_real))
  and (select count(*) from public.tasks where id::text like '0ea1%') = 3
  and not exists (select 1 from public.messages where task_id::text like '0ea1%' and sender_id not in (select id from public.rehearsal_real)),
  'no real person on a test task, and the real tasks untouched');
-- Positive control: a real message to Parth does pop up (so 0 above means something).
select pg_temp.as_user('nit.gami@real.example');
select public.send_message(gen_random_uuid(), '0ea1aaaa-0000-4000-a000-000000000001', 'Rehearsal: please check the deck', null, '{}', '[]', '{}');
select pg_temp.signed_out();
select pg_temp.ok((select count(*) from net.calls) = (select calls from public.rehearsal_before) + 1,
  'positive control: a real message to a real person with a device makes 1 pop-up call');

select pg_temp.as_user('sunita.menon@seed.inloop.test');
select count(*) as sunita_rows from public.task_list() \gset
select pg_temp.signed_out();
select pg_temp.ok(:sunita_rows < 500, format('task_list() as Sunita (Top management) returns %s rows, under the 500 cap', :sunita_rows));
select pg_temp.as_user('kavita.iyer@seed.inloop.test');
select string_agg(split_part(full_name, ' ', 1), ', ' order by full_name) as kavita_team from public.team_overview() \gset
select pg_temp.signed_out();
select pg_temp.ok(:'kavita_team' = 'Divya, Fatima, Suresh, Vivek', format('team_overview() as Kavita shows her 4 reports (%s)', :'kavita_team'));

-- Kavita's team: 15 open tasks, 15 deadlines (counted as postgres, over all their open work).
select pg_temp.ok((select count(*) = 15 and count(distinct t.due_date) = 15 from public.tasks t
    where t.deleted_at is null and t.status <> 'done' and exists (select 1 from public.task_assignees a join public.profiles p on p.id = a.user_id
      where a.task_id = t.id and p.manager_id = (select id from public.profiles where email like 'kavita.%'))),
  'Kavita''s team has 15 open tasks with 15 different deadlines');

-- Reviewers, from the history the triggers wrote: send-backs (returned + reopened) per review decided.
create temp table reviewers as
select p.full_name, count(*) filter (where e.kind in ('approved', 'returned')) as reviews,
  count(*) filter (where e.kind in ('returned', 'reopened')) as back
from private.task_events e join public.tasks t on t.id = e.task_id join public.profiles p on p.id = e.actor_id
where e.kind in ('approved', 'returned', 'reopened') and e.actor_id = t.created_by and t.id::text like '5eed%'
group by p.full_name;
select percentile_cont(0.5) within group (order by back::numeric / reviews) as typical from reviewers where reviews >= 10 \gset
select pg_temp.ok((select bool_and((full_name = 'Kavita Iyer') = (reviews >= 10 and back >= 5 and back::numeric / reviews >= 2 * :typical)) from reviewers)
    and (select back::numeric / reviews between 0.28 and 0.4 from reviewers where full_name = 'Kavita Iyer'),
  format('only Kavita is flagged: she sends back %s, typical reviewer %s%%',
    (select back || ' of ' || reviews || ' (' || round(100.0 * back / reviews) || '%)' from reviewers where full_name = 'Kavita Iyer'), round(100 * :typical)));
-- Made late by review: handed in on or before the due date, approved after it.
create temp table late_by_review as
select p.full_name, count(*) as n
from public.tasks t join public.profiles p on p.id = t.created_by
cross join lateral (select max(created_at) as h from private.task_events e where e.task_id = t.id and e.kind = 'submitted') s
where t.id::text like '5eed%' and t.status = 'done' and t.due_date is not null
  and (s.h at time zone 'Asia/Kolkata')::date <= t.due_date and (t.completed_at at time zone 'Asia/Kolkata')::date > t.due_date
group by p.full_name;
select pg_temp.ok((select full_name from late_by_review order by n desc limit 1) = 'Harpreet Bedi',
  format('Harpreet''s slow reviews made the most work late: %s', (select string_agg(split_part(full_name, ' ', 1) || ' ' || n, ', ' order by n desc) from late_by_review)));

-- The edge cases are there on purpose.
create temp table seed_t as select id from public.tasks where id::text like '5eed%';
create temp table edges (what text, there boolean);
insert into edges values
  ('a 200-character title', exists (select 1 from public.tasks where id in (select id from seed_t) and char_length(title) = 200)),
  ('10 tags of 24 characters', exists (select 1 from public.tasks where id in (select id from seed_t) and cardinality(tags) = 10
    and (select bool_and(char_length(x) = 24) from unnest(tags) x))),
  ('a description of 2,000+ characters', exists (select 1 from public.tasks where id in (select id from seed_t) and char_length(description) >= 2000)),
  ('Hindi (Devanagari), ₹ and emoji in chat', exists (select 1 from public.messages where task_id in (select id from seed_t) and body ~ '[ऀ-ॿ]')
    and exists (select 1 from public.messages where task_id in (select id from seed_t) and body like '%₹%')
    and exists (select 1 from public.messages where task_id in (select id from seed_t) and body like '%🙏%')),
  ('a Sunday due date', exists (select 1 from public.tasks where id in (select id from seed_t) and extract(dow from due_date) = 0)),
  ('a start date on the due date', exists (select 1 from public.tasks where id in (select id from seed_t) and start_date = due_date)),
  ('in review for 9 days', exists (select 1 from public.tasks t where t.id in (select id from seed_t) and t.status = 'in_review'
    and (select max(created_at) from private.task_events e where e.task_id = t.id and e.kind = 'submitted') <= now() - interval '8 days 12 hours')),
  ('Got it pending for 20 days', exists (select 1 from public.task_assignees a join public.tasks t on t.id = a.task_id where t.id in (select id from seed_t)
    and t.status <> 'done' and a.acknowledged_at is null and a.created_at <= now() - interval '20 days')),
  ('removed and added back', exists (select 1 from public.messages r join public.messages a2 on a2.task_id = r.task_id and a2.created_at > r.created_at
    and a2.body = replace(r.body, 'removed ', 'added ') where r.task_id in (select id from seed_t) and r.kind = 'activity' and r.body like 'removed %')),
  ('an @-add', exists (select 1 from public.messages m where m.task_id in (select id from seed_t) and m.kind = 'activity' and m.body like 'added %'
    and exists (select 1 from public.messages x where x.task_id = m.task_id and x.kind = 'text' and x.sender_id = m.sender_id
      and x.created_at between m.created_at and m.created_at + interval '1 second' and cardinality(x.mentions) > 0))),
  ('a reply to a deleted message', exists (select 1 from public.messages m join public.messages r on r.id = m.reply_to_id
    where m.task_id in (select id from seed_t) and r.deleted_at is not null)),
  ('a 50-item checklist', exists (select 1 from public.checklist_items where task_id in (select id from seed_t) group by task_id having count(*) = 50)),
  ('over-time rows', exists (select 1 from public.notifications where task_id in (select id from seed_t) and kind = 'over_time')),
  ('private tasks', exists (select 1 from public.tasks where id in (select id from seed_t) and private)),
  ('a task sent back or reopened 3 times', exists (select 1 from private.task_events where task_id in (select id from seed_t)
    and kind in ('returned', 'reopened') group by task_id having count(*) >= 3)),
  ('a forgotten timer (over 7 hours)', exists (select 1 from public.time_entries where task_id in (select id from seed_t) and minutes is null
    and started_at <= now() - interval '7 hours')),
  ('a leaver''s work handed over', exists (select 1 from public.messages where task_id in (select id from seed_t) and body = 'removed Imran Qureshi')),
  ('extensions asked while overdue', exists (select 1 from private.task_events e join public.tasks t on t.id = e.task_id where t.id in (select id from seed_t)
    and e.kind = 'due' and e.new_due > e.old_due and (e.created_at at time zone 'Asia/Kolkata')::date > e.old_due)),
  ('take-backs', exists (select 1 from private.task_events where task_id in (select id from seed_t) and kind = 'taken_back'));
select pg_temp.ok(bool_and(there), 'edge cases: ' || string_agg(what || case when there then '' else ' MISSING' end, ', ')) from edges;

-- Unread bells, as each test person's bell shows them: the silent, the overloaded and the away pile up;
-- the stars and the chatty don't.
create temp table unread (who text, kind text, n int);
do $$
declare r record; v int;
begin
  for r in select p.id, p.full_name, coalesce(x.kind, 'other') as kind from public.profiles p
    left join (values ('Lakshmi','silent'), ('Mohan','silent'), ('Gaurav','silent'), ('Neha','star'), ('Fatima','star'), ('Shweta','star'),
      ('Tejas','star'), ('Srinivas','star'), ('Farhan','star'), ('Jyoti','chatty'), ('Simran','chatty'), ('Anitha','chatty'), ('Ankit','chatty'),
      ('Nisha','chatty'), ('Rajesh','director'), ('Sunita','director'), ('Vikram','director'), ('Priyanka','overloaded'), ('Siddharth','overloaded'),
      ('Karthik','away'), ('Prachi','away'), ('Sunil','away')) x(first, kind) on x.first = split_part(p.full_name, ' ', 1)
    where p.email like '%@seed.inloop.test' and p.deactivated_at is null and p.joined_at is not null
  loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.id)::text, true);
    perform set_config('role', 'authenticated', true);
    v := (public.my_notifications()->>'unread')::int;
    perform set_config('role', 'none', true);
    insert into unread values (r.full_name, r.kind, v);
  end loop;
end $$;
select pg_temp.signed_out();
select pg_temp.ok((select avg(n) from unread where kind in ('silent', 'overloaded', 'away')) >= 5
    and (select avg(n) from unread where kind in ('silent', 'overloaded', 'away')) > 3 * (select avg(n) from unread where kind in ('star', 'chatty'))
    and (select max(n) from unread where kind in ('star', 'chatty')) <= 8 and (select max(n) from unread) <= 60,
  format('unread bells: %s', (select string_agg(kind || ' ' || lo || '–' || hi || ' (avg ' || av || ')', ', ' order by kind)
    from (select kind, min(n) lo, max(n) hi, round(avg(n)) av from unread group by kind) k)));

-- The KPI page and the dashboard on this data (Phases 4 and 5).
select id as kavita from public.profiles where email like 'kavita.%' \gset
select id as harpreet from public.profiles where email like 'harpreet.%' \gset
select pg_temp.as_user('sunita.menon@seed.inloop.test');
select public.team_dashboard() as dash_sunita \gset
select pg_temp.as_user('rajesh.agarwal@seed.inloop.test');
select public.team_dashboard() as dash_rajesh \gset
select public.person_kpis(:'harpreet', (now() at time zone 'Asia/Kolkata')::date - 89, (now() at time zone 'Asia/Kolkata')::date) as kpi_harpreet \gset
select pg_temp.as_user('kavita.iyer@seed.inloop.test');
select public.team_dashboard() as dash_kavita \gset
select pg_temp.signed_out();
select pg_temp.ok((select array_agg(f->>'person_id') from jsonb_array_elements((:'dash_sunita')::jsonb->'review_flags') f) = array[:'kavita']
    and (select array_agg(f->>'person_id') from jsonb_array_elements((:'dash_rajesh')::jsonb->'review_flags') f) = array[:'kavita']
    and jsonb_array_length((:'dash_kavita')::jsonb->'review_flags') = 0,
  format('team_dashboard() review_flags: Kavita only (as Sunita and Rajesh: %s), and nobody in Kavita''s own team',
    (select string_agg(f->>'sent_back_pct' || '% vs typical ' || (f->>'typical_pct') || '%', ', ') from jsonb_array_elements((:'dash_sunita')::jsonb->'review_flags') f)));
create temp table harpreet_late as
select g->>'title' as title
from jsonb_array_elements((:'kpi_harpreet')::jsonb->'given') g
cross join lateral (select (g->>'completed_at')::timestamptz as c) c
cross join lateral (select max((e->>'at')::timestamptz) as back from jsonb_array_elements(g->'events') e
  where e->>'kind' in ('returned', 'reopened') and (e->>'at')::timestamptz <= c.c) b
cross join lateral (select max((e->>'at')::timestamptz) as h from jsonb_array_elements(g->'events') e
  where e->>'kind' = 'submitted' and (e->>'at')::timestamptz <= c.c and (b.back is null or (e->>'at')::timestamptz > b.back)) s
where g->>'status' = 'done' and g->>'due_date' is not null and s.h is not null
  and (s.h at time zone 'Asia/Kolkata')::date <= (g->>'due_date')::date and (c.c at time zone 'Asia/Kolkata')::date > (g->>'due_date')::date;
select pg_temp.ok((select count(*) from harpreet_late) >= 3,
  format('person_kpis(Harpreet): %s tasks he gave were handed in on or before the due date and approved after it (made late by review); baseline %s%%',
    (select count(*) from harpreet_late), round(100 * ((:'kpi_harpreet')::jsonb->>'reviews_baseline')::numeric)));

-- How long the reads take, on this data.
\o
\echo
\echo 'EXPLAIN ANALYZE task_list(): Sunita (Top management), Kavita (manager), Neha (employee); team_overview() as Sunita'
select pg_temp.as_user('sunita.menon@seed.inloop.test') \g /dev/null
explain (analyze, costs off, summary on) select * from public.task_list();
select pg_temp.as_user('kavita.iyer@seed.inloop.test') \g /dev/null
explain (analyze, costs off, summary on) select * from public.task_list();
select pg_temp.as_user('neha.joshi@seed.inloop.test') \g /dev/null
explain (analyze, costs off, summary on) select * from public.task_list();
select pg_temp.as_user('sunita.menon@seed.inloop.test') \g /dev/null
explain (analyze, costs off, summary on) select * from public.team_overview();
\echo 'EXPLAIN ANALYZE team_dashboard(): as Kavita, as Sunita'
select pg_temp.as_user('kavita.iyer@seed.inloop.test') \g /dev/null
explain (analyze, costs off, summary on) select public.team_dashboard();
select pg_temp.as_user('sunita.menon@seed.inloop.test') \g /dev/null
explain (analyze, costs off, summary on) select public.team_dashboard();
\echo 'EXPLAIN ANALYZE person_kpis(last 90 days) as Rajesh (Top management): Kavita, Harpreet, Neha, Manoj, Sunita'
select pg_temp.as_user('rajesh.agarwal@seed.inloop.test') \g /dev/null
select (now() at time zone 'Asia/Kolkata')::date - 89 as p_from, (now() at time zone 'Asia/Kolkata')::date as p_to \gset
explain (analyze, costs off, summary on) select public.person_kpis((select id from public.profiles where email like 'kavita.%'), :'p_from', :'p_to');
explain (analyze, costs off, summary on) select public.person_kpis((select id from public.profiles where email like 'harpreet.%'), :'p_from', :'p_to');
explain (analyze, costs off, summary on) select public.person_kpis((select id from public.profiles where email like 'neha.%'), :'p_from', :'p_to');
explain (analyze, costs off, summary on) select public.person_kpis((select id from public.profiles where email like 'manoj.%'), :'p_from', :'p_to');
explain (analyze, costs off, summary on) select public.person_kpis((select id from public.profiles where email like 'sunita.%'), :'p_from', :'p_to');
select pg_temp.signed_out() \g /dev/null

-- Five chats, as text, for the owner.
\echo
\echo 'Five sample chats'
\pset format unaligned
\pset tuples_only on
with picks as (
  select distinct on (n) id, title, n from (values
    ('Follow up Sharma Distributors – ₹4,80,000 overdue 60+ days', 1), ('Key accounts – Raghav Steel ledger reconciliation', 3)) v(title0, n)
  join public.tasks t on t.title = v.title0 and t.id::text like '5eed%'
  union all
  select * from (select t.id, t.title, 2 from public.tasks t where t.id::text like '5eed%'
    order by (select count(*) from private.task_events e where e.task_id = t.id and e.kind in ('returned', 'reopened')) desc, t.created_at limit 1) m
  union all
  select * from (select t.id, t.title, 4 from public.tasks t where t.created_by = (select id from public.profiles where email like 'harpreet.%')
    and t.status = 'done' and t.id::text like '5eed%' and exists (select 1 from public.messages m where m.task_id = t.id and m.kind = 'text' and m.reply_to_id is not null)
    order by (select count(*) from public.messages m where m.task_id = t.id and m.kind = 'text') desc limit 1) a
  union all
  select * from (select t.id, t.title, 5 from public.tasks t where t.id::text like '5eed%' and exists (select 1 from private.task_events e where e.task_id = t.id and e.kind = 'due' and e.reason_id is not null)
    and t.created_by <> (select id from public.profiles where email like 'irfan.%') order by t.created_at desc limit 1) b
)
select format(E'\n%s. %s\n%s', p.n, p.title, string_agg(
  to_char(m.created_at at time zone 'Asia/Kolkata', 'DD Mon HH24:MI') || '  ' || split_part(s.full_name, ' ', 1) ||
  case when m.kind = 'activity' then ' ' || m.body when m.deleted_at is not null then ': (deleted)' else ': ' || m.body end ||
  case when m.edited_at is not null then ' (edited)' else '' end, E'\n' order by m.created_at))
from picks p join public.messages m on m.task_id = p.id join public.profiles s on s.id = m.sender_id
group by p.n, p.title order by p.n;
\pset tuples_only off
\pset format aligned

-- The reseed path: cleanup.sql takes the test company out without touching the real people, and the
-- same seed loads again.
\echo
\echo 'cleanup.sql'
\ir cleanup.sql
\o /dev/null
select pg_temp.ok(not exists (select 1 from public.tasks where id::text like '5eed%')
    and not exists (select 1 from public.notifications n join public.profiles p on p.id = n.user_id where p.email like '%@seed.inloop.test')
    and not exists (select 1 from public.departments where name in ('Taxation', 'Sales North'))
    and (select count(*) from public.tasks where id::text like '0ea1%') = 3
    and (select count(*) from public.profiles where email like '%@seed.inloop.test' and deactivated_at is null and away_until is null) = 50,
  'cleanup.sql removed the test company''s data and left the real people''s');
\o
\echo 'loading the test company again'
\ir out/seed.sql
\echo 'Rehearsal: all checks passed'
