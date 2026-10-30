-- The loader's fixed part. design/seed/seed.ts writes it into out/seed.sql after the story's data:
-- seed_people, seed_depts, seed_ev (the events, in time order), seed_tasks and seed_expect (how each
-- task ends). Runs inside seed.sql's one transaction, as postgres, with nobody signed in.
--
--   1. Guards: the 50 accounts exist, nothing of the test company is loaded yet, there's an owner.
--   2. Places: the directors onto the centre with nobody signed in; then Rajesh places everyone else
--      and makes the departments through the org chart's own functions.
--   3. The replay: each event signs in as its person (as supabase/tests/rls.sql's as_user does) and
--      calls the app's real function; then, signed out, everything the event stamped is moved back to
--      the event's time. Any refusal stops the whole load and names the event.
--   4. The final pass: updated_at, completed_at and deleted_at from the story (guard_task always
--      stamps them now), with the tasks table's own triggers off for this one statement.
--   5. Checks before commit; any failure undoes everything.

-- 1. Guards --------------------------------------------------------------------------------------------
do $$
declare
  v_n int;
begin
  select count(*) into v_n from seed_people s left join public.profiles p on p.id = s.id and lower(p.email) = s.email where p.id is null;
  if v_n > 0 then
    raise exception 'Seed: % of the 50 test accounts are missing. Make them first (accounts.ts up; on the harness, out/local-accounts.sql).', v_n;
  end if;
  if exists (select 1 from public.profiles where email ~* '@seed\.inloop\.test$' and id not in (select id from seed_people)) then
    raise exception 'Seed: there are accounts on the test domain that this seed doesn''t know.';
  end if;
  if exists (select 1 from public.tasks where created_by in (select id from seed_people))
     or exists (select 1 from public.task_assignees where user_id in (select id from seed_people))
     or exists (select 1 from public.messages where sender_id in (select id from seed_people))
     or exists (select 1 from public.time_entries where user_id in (select id from seed_people)) then
    raise exception 'Seed: test-company data is already loaded. Run design/seed/cleanup.sql first.';
  end if;
  if exists (select 1 from public.profiles where id in (select id from seed_people) and (deactivated_at is not null or away_until is not null or is_owner)) then
    raise exception 'Seed: a test account is deactivated, on leave or the owner. Run design/seed/cleanup.sql first.';
  end if;
  if not exists (select 1 from public.profiles where is_owner and deactivated_at is null and id not in (select id from seed_people)) then
    raise exception 'Seed: there is no owner.';
  end if;
  if (select string_agg(position || ':' || tier, ',' order by position) from public.levels) is distinct from '0:top_management,1:manager,2:employee' then
    raise exception 'Seed: the layers aren''t the standard three (Top, Middle and Lower management).';
  end if;
  if exists (select 1 from public.departments d join seed_depts s on lower(s.name) = lower(d.name)) then
    raise exception 'Seed: these departments already exist: %',
      (select string_agg(d.name, ', ') from public.departments d join seed_depts s on lower(s.name) = lower(d.name));
  end if;
  if exists (select 1 from public.push_subscriptions where user_id in (select id from seed_people)) then
    raise exception 'Seed: a test account has a device for notifications. Remove it first (cleanup.sql does).';
  end if;
  if (select max(at) from seed_ev) >= now() then
    raise exception 'Seed: the story ends after now. Generate it again.';
  end if;
end $$;

-- Real people: everyone not on the test domain. How their places stand now, to compare at the end.
create temp table seed_real on commit drop as
  select id from public.profiles where email !~* '@seed\.inloop\.test$';
create temp table seed_before on commit drop as select
  (select md5(coalesce(string_agg(concat_ws('|', id, role, manager_id, level_id, is_owner, deactivated_at, away_until), ',' order by id), ''))
   from public.profiles where id in (select id from seed_real)) as people,
  (select md5(coalesce(string_agg(concat_ws('|', department_id, user_id, is_lead), ',' order by department_id, user_id), ''))
   from public.department_members where user_id in (select id from seed_real)) as depts;

-- 2. Places --------------------------------------------------------------------------------------------
-- The directors go to the centre with nobody signed in, the dashboard's way: from the app only the
-- owner moves people into Top management, and the seed never acts as a real person.
update public.profiles p set level_id = (select id from public.levels where position = 0)
from seed_people s where s.id = p.id and s.pos = 0;
update public.profiles p set created_at = s.created, joined_at = s.joined from seed_people s where s.id = p.id;
do $$
declare
  v_moves jsonb := (select jsonb_agg(jsonb_build_object('user', s.id, 'level', l.id, 'manager', s.mgr, 'angle', null))
    from seed_people s join public.levels l on l.position = s.pos where s.pos > 0);
  v_depts jsonb := (select jsonb_agg(jsonb_build_object('name', name, 'lead', lead, 'members', to_jsonb(members))) from seed_depts);
  v_by uuid := (select id from seed_people where email like 'rajesh.%');
  d jsonb;
  m text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', v_by)::text, true);
  perform set_config('role', 'authenticated', true);
  perform public.move_people(v_moves);
  for d in select * from jsonb_array_elements(v_depts) loop
    perform public.create_department(d->>'name');
    for m in select * from jsonb_array_elements_text(d->'members') loop
      perform public.set_department_member((select id from public.departments where lower(name) = lower(d->>'name')), m::uuid,
        case when m = d->>'lead' then 'lead' else 'member' end);
    end loop;
  end loop;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
end $$;
update public.departments set created_at = (select min(created) from seed_people) where lower(name) in (select lower(name) from seed_depts);

-- 3. The replay ------------------------------------------------------------------------------------------
-- A row an event wrote holds now() (this transaction's start) or clock_timestamp() (at least c, the clock
-- when the event began); every earlier event's rows are back in the past already. So ">= now()" finds
-- exactly this event's rows, and they move to the event's time p, keeping their order within it.
create or replace function pg_temp.at(v timestamptz, p timestamptz, c timestamptz) returns timestamptz language sql stable as
  $$ select case when v >= now() then p + greatest(v - c, interval '0') else v end $$;
-- What gets moved back: every timestamptz column of every table with a task_id (so a column added later
-- is covered too), and the task's own created_at and update_asked_at. Not updated_at, completed_at and
-- deleted_at: the final pass sets them.
do $$
declare
  r record;
  v_body text := '';
begin
  for r in
    select n.nspname, c.relname,
      string_agg(format('%1$I = pg_temp.at(%1$I, _p, _c)', a.attname), ', ' order by a.attnum) as sets,
      string_agg(format('%I >= now()', a.attname), ' or ' order by a.attnum) as hit
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    where n.nspname in ('public', 'private') and c.relkind in ('r', 'p') and a.atttypid = 'timestamptz'::regtype
      and exists (select 1 from pg_attribute k where k.attrelid = c.oid and k.attname = 'task_id' and not k.attisdropped)
    group by n.nspname, c.relname
    order by 1, 2
  loop
    v_body := v_body || format('update %I.%I set %s where task_id = _t and (%s);', r.nspname, r.relname, r.sets, r.hit) || chr(10);
  end loop;
  v_body := v_body || 'update public.tasks set created_at = pg_temp.at(created_at, _p, _c), update_asked_at = pg_temp.at(update_asked_at, _p, _c)'
    || ' where id = _t and (created_at >= now() or update_asked_at >= now());';
  execute format('create or replace function pg_temp.restamp(_t uuid, _p timestamptz, _c timestamptz) returns void language plpgsql as %L',
    'begin ' || v_body || ' end');
end $$;

do $$
declare
  e record;
  c timestamptz;
  t public.tasks;
  cur uuid[];
  v text;
begin
  for e in select * from seed_ev order by n loop
    if e.at >= now() then
      raise exception 'it is after the load began: generate the story again';
    end if;
    c := clock_timestamp();
    if e.kind = 'edit' then
      select * into t from public.tasks where id = e.task;
      cur := array(select user_id from public.task_assignees where task_id = e.task order by created_at);
    end if;
    if e.actor is not null then
      perform set_config('request.jwt.claims', json_build_object('sub', e.actor)::text, true);
      perform set_config('role', 'authenticated', true);
    end if;
    case e.kind
    when 'create' then
      perform public.create_task(e.task, e.a->>'title', e.a->>'desc', e.a->>'pri', (e.a->>'due')::date,
        array(select jsonb_array_elements_text(e.a->'to')::uuid), (e.a->>'start')::date,
        array(select jsonb_array_elements_text(e.a->'tags')), (e.a->>'private')::boolean);
    when 'plan' then
      perform public.set_planned_time(e.task, (e.a->>'user')::uuid, (e.a->>'min')::int);
    when 'ack' then -- Got it, as the app taps it: the database stamps its own time
      update public.task_assignees set acknowledged_at = now() where task_id = e.task and user_id = e.actor and acknowledged_at is null;
      if not found then
        raise exception 'Got it: nothing pending';
      end if;
    when 'status' then -- as the panel and the board change it
      update public.tasks set status = e.a->>'to' where id = e.task;
      if not found then
        raise exception 'status: the task wasn''t updated';
      end if;
    when 'reopen' then
      perform public.reopen_task(e.task, e.a->>'why');
    when 'ask' then
      perform public.ask_for_update(e.task);
    when 'msg' then -- an edit or a delete happens within the same event: the 15 minutes run on the real clock
      perform public.send_message((e.a->>'id')::uuid, e.task, e.a->>'body', (e.a->>'reply')::uuid,
        array(select jsonb_array_elements_text(coalesce(e.a->'mentions', '[]'))::uuid), '[]'::jsonb,
        array(select jsonb_array_elements_text(coalesce(e.a->'add', '[]'))::uuid));
      if e.a ? 'edit' then
        perform public.edit_message((e.a->>'id')::uuid, e.a->>'edit');
      end if;
      if e.a ? 'del' then
        perform public.delete_message((e.a->>'id')::uuid);
      end if;
    when 'read' then
      perform public.mark_task_read(e.task);
    when 'bell_read' then -- "Mark all read" in the bell
      update public.notifications set read_at = now() where user_id = e.actor and read_at is null;
    when 'edit' then -- the creator's Edit: every field as it is, with the event's changes
      perform public.update_task(e.task, coalesce(e.a->>'title', t.title), t.description, coalesce(e.a->>'pri', t.priority),
        t.start_date, case when e.a ? 'due' then (e.a->>'due')::date else t.due_date end, t.tags, t.private,
        case when e.a ? 'to' then array(select jsonb_array_elements_text(e.a->'to')::uuid) else cur end);
    when 'extend' then
      perform public.extend_due_date(e.task, (e.a->>'due')::date, e.a->>'why');
    when 'check_add' then
      perform public.save_checklist_item((e.a->>'id')::uuid, e.task, e.a->>'title', '', (e.a->>'person')::uuid, (e.a->>'due')::date);
    when 'check_tick' then
      perform public.tick_checklist_item((e.a->>'id')::uuid, true);
    when 'time' then
      perform public.save_time((e.a->>'id')::uuid, e.task, (e.a->>'day')::date, (e.a->>'min')::int);
    when 'timer' then
      perform public.start_timer(e.task);
    when 'star' then
      insert into public.task_stars (user_id, task_id) values (e.actor, e.task);
    when 'bin' then
      perform public.bin_task(e.task);
    when 'restore' then
      perform public.restore_task(e.task);
    when 'away' then
      perform public.set_away((e.a->>'user')::uuid, (e.a->>'until')::date);
    when 'deactivate' then
      perform public.deactivate_user((e.a->>'user')::uuid, (e.a->>'to')::uuid);
    when 'remind' then
      -- The 09:00 job (private.send_due_reminders) as it would have run that morning, for the test
      -- company's tasks only, stamped 09:00.
      insert into public.notifications (user_id, task_id, kind, preview, created_at)
      with due as (
        select t2.id, t2.created_by, t2.status, t2.due_date - (e.a->>'day')::date as days
        from public.tasks t2 join seed_tasks s on s.id = t2.id
        where t2.status in ('todo', 'in_progress') and t2.deleted_at is null
          and t2.due_date - (e.a->>'day')::date in (2, 1, -1)
      ), reminders as (
        select m as user_id, d.id as task_id, 'due_in_2_days' as kind, null::text as preview
        from due d cross join lateral private.task_members(d.id) m
        where d.days = 2
        union all
        select a.user_id, d.id, 'due_soon', null
        from due d join public.task_assignees a on a.task_id = d.id
        where d.days = 1
        union all
        select d.created_by, d.id, 'overdue', left(concat_ws(' · ', case d.status when 'todo' then 'To do' else 'In progress' end, (
            select string_agg(split_part(p.full_name, ' ', 1), ', ' order by a.created_at, p.full_name)
            from public.task_assignees a join public.profiles p on p.id = a.user_id
            where a.task_id = d.id)), 140)
        from due d
        where d.days = -1
      )
      select r.user_id, r.task_id, r.kind, r.preview, e.at
      from reminders r join public.profiles p on p.id = r.user_id and p.deactivated_at is null;
    end case;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claims', '', true);
    if e.a ? 'expect' then
      select status into v from public.tasks where id = e.task;
      if v is distinct from e.a->>'expect' then
        raise exception 'the task is now %, the story says %', v, e.a->>'expect';
      end if;
    end if;
    case e.kind
    when 'bell_read' then
      update public.notifications set read_at = pg_temp.at(read_at, e.at, c) where user_id = e.actor and read_at >= now();
    when 'deactivate' then -- it moves work on several tasks; and the profile's own stamp
      perform pg_temp.restamp(s.id, e.at, c) from seed_tasks s;
      update public.profiles set deactivated_at = e.at where id = (e.a->>'user')::uuid;
    when 'away', 'remind' then
      null;
    else
      perform pg_temp.restamp(e.task, e.at, c);
    end case;
  end loop;
exception when others then
  raise exception 'Seed event % was refused: % by %, task "%", at % IST: %', e.n, e.kind,
    coalesce((select full_name from seed_people where id = e.actor), 'nobody'),
    coalesce((select x.a->>'title' from seed_ev x where x.task = e.task and x.kind = 'create'), '-'),
    to_char(e.at at time zone 'Asia/Kolkata', 'DD Mon HH24:MI:SS'), sqlerrm;
end $$;

-- 4. The final pass ----------------------------------------------------------------------------------------
alter table public.tasks disable trigger user;
update public.tasks t set updated_at = x.updated_at, completed_at = x.completed_at, deleted_at = x.deleted_at
from seed_expect x where x.id = t.id;
alter table public.tasks enable trigger user;

-- 5. Checks before commit ------------------------------------------------------------------------------------
-- Rows this transaction wrote (or rewrote): their xmin is this transaction or one of its subtransactions.
create or replace function pg_temp.mine(x xid) returns boolean language sql stable as
  $$ select coalesce(txid_status(((txid_current() >> 32) << 32) + x::text::bigint) = 'in progress', false) $$;
do $$
declare
  r record;
  v bigint;
  v_bad text;
  v_key text;
begin
  -- Every task ends as the story says: status, bin, due date, who's on it and who tapped Got it.
  select string_agg(coalesce(t.title, x.id::text), '; ') into v_bad
  from seed_expect x left join public.tasks t on t.id = x.id
  where t.id is null or t.status <> x.status or (t.deleted_at is not null) <> x.binned or t.due_date is distinct from x.due
    or (t.status = 'done') <> (t.completed_at is not null)
    or x.people <> coalesce((select string_agg(a.user_id::text, ',' order by a.user_id) from public.task_assignees a where a.task_id = x.id), '')
    or x.acked <> coalesce((select string_agg(a.user_id::text, ',' order by a.user_id) from public.task_assignees a
      where a.task_id = x.id and a.acknowledged_at is not null), '');
  if v_bad is not null then
    raise exception 'Seed check: these tasks end differently from the story: %', left(v_bad, 600);
  end if;
  if (select count(*) from public.tasks where id in (select id from seed_tasks)) <> (select count(*) from seed_expect) then
    raise exception 'Seed check: the number of tasks differs from the story';
  end if;

  -- Nothing stamped now or later: every timestamptz column of tasks and of every table with a task_id,
  -- on the test company's tasks; the test people and their departments.
  for r in
    select n.nspname, c.relname, a.attname, c.oid = 'public.tasks'::regclass as is_tasks
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    where n.nspname in ('public', 'private') and c.relkind in ('r', 'p') and a.atttypid = 'timestamptz'::regtype
      and (c.oid = 'public.tasks'::regclass
        or exists (select 1 from pg_attribute k where k.attrelid = c.oid and k.attname = 'task_id' and not k.attisdropped))
  loop
    execute format('select count(*) from %I.%I where %I in (select id from seed_tasks) and %I >= now()',
      r.nspname, r.relname, case when r.is_tasks then 'id' else 'task_id' end, r.attname) into v;
    if v > 0 then
      raise exception 'Seed check: % rows of %.% have % at now or later', v, r.nspname, r.relname, r.attname;
    end if;
  end loop;
  if exists (select 1 from public.profiles where id in (select id from seed_people)
      and (created_at >= now() or joined_at >= now() or deactivated_at >= now()))
     or exists (select 1 from public.departments where lower(name) in (select lower(name) from seed_depts) and created_at >= now()) then
    raise exception 'Seed check: a test person or department is stamped now or later';
  end if;

  -- No real person anywhere on the test company's tasks: in no column that points at a person, in any
  -- table with a task_id, nor as a task's creator.
  for r in
    select n.nspname, c.relname, a.attname, c.oid = 'public.tasks'::regclass as is_tasks
    from pg_constraint f
    join pg_class c on c.oid = f.conrelid join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attnum = f.conkey[1]
    where f.contype = 'f' and f.confrelid = 'public.profiles'::regclass and cardinality(f.conkey) = 1
      and (c.oid = 'public.tasks'::regclass
        or exists (select 1 from pg_attribute k where k.attrelid = c.oid and k.attname = 'task_id' and not k.attisdropped))
  loop
    execute format('select count(*) from %I.%I where %I in (select id from seed_tasks) and %I in (select id from seed_real)',
      r.nspname, r.relname, case when r.is_tasks then 'id' else 'task_id' end, r.attname) into v;
    if v > 0 then
      raise exception 'Seed check: a real person is in %.%.% on a test task', r.nspname, r.relname, r.attname;
    end if;
  end loop;

  -- What this transaction wrote is the test company's only: rows on other tasks, other profiles and
  -- departments, real people's bell rows, devices.
  for r in
    select n.nspname, c.relname, c.oid = 'public.tasks'::regclass as is_tasks
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'private') and c.relkind in ('r', 'p')
      and (c.oid = 'public.tasks'::regclass
        or exists (select 1 from pg_attribute k where k.attrelid = c.oid and k.attname = 'task_id' and not k.attisdropped))
  loop
    execute format('select count(*) from %I.%I where pg_temp.mine(xmin) and %I not in (select id from seed_tasks)',
      r.nspname, r.relname, case when r.is_tasks then 'id' else 'task_id' end) into v;
    if v > 0 then
      raise exception 'Seed check: % rows of %.% on tasks outside the test company were written', v, r.nspname, r.relname;
    end if;
  end loop;
  if exists (select 1 from public.notifications where pg_temp.mine(xmin) and user_id in (select id from seed_real)) then
    raise exception 'Seed check: a real person got a bell row';
  end if;
  if exists (select 1 from public.profiles where pg_temp.mine(xmin) and id not in (select id from seed_people))
     or exists (select 1 from public.department_members where pg_temp.mine(xmin) and user_id not in (select id from seed_people))
     or exists (select 1 from public.departments where pg_temp.mine(xmin) and lower(name) not in (select lower(name) from seed_depts)) then
    raise exception 'Seed check: a real person''s profile or a department outside the test company was written';
  end if;
  if exists (select 1 from public.push_subscriptions where pg_temp.mine(xmin) or user_id in (select id from seed_people)) then
    raise exception 'Seed check: a device was saved, or a test person has one';
  end if;
  if (select md5(coalesce(string_agg(concat_ws('|', id, role, manager_id, level_id, is_owner, deactivated_at, away_until), ',' order by id), ''))
      from public.profiles where id in (select id from seed_real)) <> (select people from seed_before)
     or (select md5(coalesce(string_agg(concat_ws('|', department_id, user_id, is_lead), ',' order by department_id, user_id), ''))
      from public.department_members where user_id in (select id from seed_real)) <> (select depts from seed_before) then
    raise exception 'Seed check: a real person''s place, leave or departments changed';
  end if;
end $$;

-- The summary -----------------------------------------------------------------------------------------------
do $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v text;
begin
  with t as (select * from public.tasks where id in (select id from seed_tasks)), o as (select * from t where status <> 'done' and deleted_at is null)
  select concat_ws(chr(10),
    'Test company loaded. As it stands now (' || to_char(now() at time zone 'Asia/Kolkata', 'DD Mon HH24:MI') || ' IST):',
    format('  tasks %s: done %s, open %s, in the bin %s (restored earlier %s), private %s',
      (select count(*) from t), (select count(*) from t where status = 'done' and deleted_at is null), (select count(*) from o),
      (select count(*) from t where deleted_at is not null), (select count(*) from seed_ev where kind = 'restore'), (select count(*) from t where private)),
    format('  open: to do %s, in progress %s, in review %s (%s past due); overdue %s; due today %s, tomorrow %s, in 2 days %s',
      (select count(*) from o where status = 'todo'), (select count(*) from o where status = 'in_progress'), (select count(*) from o where status = 'in_review'),
      (select count(*) from o where status = 'in_review' and due_date < v_today), (select count(*) from o where due_date < v_today),
      (select count(*) from o where due_date = v_today), (select count(*) from o where due_date = v_today + 1), (select count(*) from o where due_date = v_today + 2)),
    format('  Got it pending %s; timers running %s',
      (select count(*) from public.task_assignees a join o on o.id = a.task_id where a.acknowledged_at is null),
      (select count(*) from public.time_entries where task_id in (select id from seed_tasks) and minutes is null)),
    format('  messages %s (activity lines %s, with @mentions %s, replies %s, edited %s, deleted %s)',
      (select count(*) from public.messages where task_id in (select id from seed_tasks) and kind = 'text'),
      (select count(*) from public.messages where task_id in (select id from seed_tasks) and kind = 'activity'),
      (select count(*) from public.messages where task_id in (select id from seed_tasks) and cardinality(mentions) > 0),
      (select count(*) from public.messages where task_id in (select id from seed_tasks) and reply_to_id is not null),
      (select count(*) from public.messages where task_id in (select id from seed_tasks) and edited_at is not null),
      (select count(*) from public.messages where task_id in (select id from seed_tasks) and deleted_at is not null)),
    format('  history: %s', (select string_agg(kind || ' ' || n, ', ' order by kind) from (select kind, count(*) n from private.task_events
      where task_id in (select id from seed_tasks) group by kind) k)),
    format('  bell rows %s (%s unread); time entries %s (%s h); checklist items %s (%s ticked); stars %s',
      (select count(*) from public.notifications where task_id in (select id from seed_tasks)),
      (select count(*) from public.notifications where task_id in (select id from seed_tasks) and read_at is null),
      (select count(*) from public.time_entries where task_id in (select id from seed_tasks)),
      (select coalesce(sum(minutes), 0) / 60 from public.time_entries where task_id in (select id from seed_tasks)),
      (select count(*) from public.checklist_items where task_id in (select id from seed_tasks)),
      (select count(*) from public.checklist_items where task_id in (select id from seed_tasks) and done_at is not null),
      (select count(*) from public.task_stars where task_id in (select id from seed_tasks))),
    'All seed checks passed.') into v;
  raise notice '%', v;
end $$;
