-- The 1x test company on the throwaway harness database, for the scale runs (design/perf/build.sh):
-- the real people's stand-ins exactly as design/seed/rehearse.sql makes them, then the seed load, then
-- a Team leads layer so some teams are two levels deep.
\set ON_ERROR_STOP on
\set QUIET on

create schema net;
create table net.calls (id bigserial primary key, url text, body jsonb, at timestamptz not null default clock_timestamp());
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}',
  timeout_milliseconds int default 5000) returns bigint language sql as
  $$ insert into net.calls (url, body) values (url, body) returning id $$;
insert into private.push_settings values (true, 'https://inloop.example/api/push/send', repeat('s', 40));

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
\o /dev/null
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
\o
\ir ../seed/out/local-accounts.sql
\ir ../seed/out/seed.sql

-- Deeper teams, as rls.sql's Team leads layer: Ankit leads Ayesha and Megha in Pooja's team, Shweta
-- leads Manoj and Jyoti in Irfan's. Done by Rajesh through the org chart's own functions.
\o /dev/null
select set_config('request.jwt.claims', json_build_object('sub', (select id from public.profiles where email = 'rajesh.agarwal@seed.inloop.test'))::text, false);
set role authenticated;
select public.save_levels(jsonb_build_array(
  jsonb_build_object('id', (select id from public.levels where position = 0), 'name', 'Top management', 'tier', 'top_management'),
  jsonb_build_object('id', (select id from public.levels where position = 1), 'name', 'Middle management', 'tier', 'manager'),
  jsonb_build_object('id', null, 'name', 'Team leads', 'tier', 'manager'),
  jsonb_build_object('id', (select id from public.levels where position = 2), 'name', 'Lower management', 'tier', 'employee')));
select public.move_people((select jsonb_agg(jsonb_build_object('user', p.id, 'level', (select id from public.levels where position = m.pos),
    'manager', (select id from public.profiles where email = m.boss), 'angle', null))
  from (values ('ankit.bansal', 2, 'pooja.malhotra@seed.inloop.test'), ('ayesha.khan', 3, 'ankit.bansal@seed.inloop.test'),
    ('megha.saxena', 3, 'ankit.bansal@seed.inloop.test'), ('shweta.deshmukh', 2, 'irfan.shaikh@seed.inloop.test'),
    ('manoj.tiwari', 3, 'shweta.deshmukh@seed.inloop.test'), ('jyoti.yadav', 3, 'shweta.deshmukh@seed.inloop.test')) m (who, pos, boss)
  join public.profiles p on p.email = m.who || '@seed.inloop.test'));
reset role;
select set_config('request.jwt.claims', '', false);
\o
vacuum analyze;
