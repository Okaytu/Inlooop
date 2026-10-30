-- Same rows before and after a migration: every read, as each person, before and after it, in one
-- transaction (so now() is the same for both) that is rolled back. Rows are compared with their place
-- in the result, EXCEPT ALL both ways; a refusal counts as a result too.
--   psql -d h5 -v mig=supabase/migrations/<file>.sql -v everyone=0 -f design/perf/same.sql
-- everyone=1: every active test person reads, and Top Management also opens every KPI page and chat.
\set ON_ERROR_STOP on
\set QUIET on
\if :{?everyone}
\else
\set everyone 0
\endif
begin;
create temp table snap (tag text, who text, call text, ord bigint, j jsonb);

create function pg_temp.reads(p_email text, p_all boolean) returns table (call text, sql text)
language sql stable as $$
  with me as (select id from public.profiles where email = p_email),
  today as (select (now() at time zone 'Asia/Kolkata')::date as d),
  kpi as (
    select p.id from public.profiles p
    where p.email in (select kpi_of from perf.persona where email = p_email)
       or (p_all and p.email like '%@seed.inloop.test')),
  chats as (
    select '5eedc0de-0000-4000-8000-000000000001'::uuid as id
    union select t.id from public.tasks t where p_all or t.id in (
      select t2.id from public.tasks t2 order by t2.created_at desc limit 40))
  select * from (values
    ('task_list', 'select * from public.task_list()'),
    ('task_list bin', 'select * from public.task_list(true)'),
    ('team_overview', 'select * from public.team_overview()'),
    ('team_dashboard', 'select public.team_dashboard()'),
    ('people', 'select * from public.people()'),
    ('assignable_people', 'select * from public.assignable_people()'),
    ('my_notifications', 'select public.my_notifications()'),
    ('my_team', 'select public.my_team()')) v
  union all
  select 'person_kpis ' || k.id || ' ' || n, format('select public.person_kpis(%L, %L, %L)', k.id,
    case n when '90d' then today.d - 89 else (today.d - interval '12 months')::date + 1 end, today.d)
  from kpi k, today, (values ('90d'), ('12m')) x (n)
  union all
  select 'task_thread ' || c.id, format('select public.task_thread(%L)', c.id) from chats c
  union all
  select 'task_time ' || c.id, format('select public.task_time(%L)', c.id) from chats c
$$;

create function pg_temp.snap(p_tag text, p_all boolean) returns void language plpgsql as $$
declare
  r record;
  c record;
  v jsonb;
begin
  for r in select email from perf.persona
    union select email from public.profiles where p_all and email like '%@seed.inloop.test' and deactivated_at is null
  loop
    for c in select * from pg_temp.reads(r.email, p_all and r.email = 'sunita.menon@seed.inloop.test') loop
      perform set_config('request.jwt.claims', json_build_object('sub', (select id from public.profiles where email = r.email))::text, true);
      perform set_config('role', 'authenticated', true);
      begin
        execute format('select coalesce(jsonb_agg(to_jsonb(x)), ''[]'') from (%s) x', c.sql) into v;
      exception when others then
        v := jsonb_build_array(jsonb_build_object('error', sqlstate, 'message', sqlerrm));
      end;
      perform set_config('role', 'none', true);
      insert into snap select p_tag, r.email, c.call, e.ord, e.j from jsonb_array_elements(v) with ordinality e (j, ord);
    end loop;
  end loop;
end $$;

select pg_temp.snap('before', :everyone::boolean);
\i :mig
select pg_temp.snap('after', :everyone::boolean);

\set QUIET off
\echo 'rows per read (before):'
select call_kind, count(distinct who) as people, count(*) as rows
from (select split_part(call, ' ', 1) as call_kind, who from snap where tag = 'before') s group by 1 order by 1;
\echo 'differences (must be none):'
select coalesce(d.side, 'none') as side, d.who, d.call, count(d.*) as rows from (
  (select 'only before' as side, who, call, ord, j from snap where tag = 'before'
   except all select 'only before', who, call, ord, j from snap where tag = 'after')
  union all
  (select 'only after', who, call, ord, j from snap where tag = 'after'
   except all select 'only after', who, call, ord, j from snap where tag = 'before')) d
group by 1, 2, 3 order by 2, 3, 1;
select case when count(*) = 0 then 'Same rows: every read but the bell and the dashboard identical before and after, in order'
  else 'DIFFERENT: ' || count(*) || ' rows' end as verdict
from ((select who, call, ord, j from snap where tag = 'before' and call not in ('my_notifications', 'team_dashboard')
       except all select who, call, ord, j from snap where tag = 'after' and call not in ('my_notifications', 'team_dashboard'))
  union all (select who, call, ord, j from snap where tag = 'after' and call not in ('my_notifications', 'team_dashboard')
       except all select who, call, ord, j from snap where tag = 'before' and call not in ('my_notifications', 'team_dashboard'))) x;
-- The runway's tasks alike in date, priority and title used to come in any order; now by id. So for the
-- dashboard: everything else, and the runway's cards as a set, must be the same.
create temp table dash as
select tag, who, j - 'runway' as rest, (select jsonb_agg(c order by c->>'id') from jsonb_array_elements(j->'runway') c) as cards
from snap where call = 'team_dashboard';
select case when count(*) = 0 then 'Dashboard: the same apart from the order of alike tasks' else 'DASHBOARD DIFFERENT: ' || count(*) end as dashboard
from ((select who, rest, cards from dash where tag = 'before' except all select who, rest, cards from dash where tag = 'after')
  union all (select who, rest, cards from dash where tag = 'after' except all select who, rest, cards from dash where tag = 'before')) x;
-- The bell's latest 30 used to break ties of one moment (the 9 AM reminders) any which way; now in a
-- fixed order. So for the bell: the unread count, and the rows newer than the 30th, must be the same.
create temp table bell as
select tag, who, j->'unread' as unread, (select jsonb_agg(i order by i->>'id') from jsonb_array_elements(j->'items') i
  where (i->>'created_at')::timestamptz > (select min((x->>'created_at')::timestamptz) from jsonb_array_elements(j->'items') x)
    or jsonb_array_length(j->'items') < 30) as newer
from snap where call = 'my_notifications';
select case when count(*) = 0 then 'Bell: the same apart from ties at the 30th row' else 'BELL DIFFERENT: ' || count(*) end as bell
from ((select who, unread, newer from bell where tag = 'before' except all select who, unread, newer from bell where tag = 'after')
  union all (select who, unread, newer from bell where tag = 'after' except all select who, unread, newer from bell where tag = 'before')) x;
rollback;
