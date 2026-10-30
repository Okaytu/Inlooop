-- The org chart (Phase 10b, design/orgchart/PLAN.md): layers, departments and the owner.
--
-- Rules, enforced here:
--   * Layers are the rings of the orbit. Position 0, the centre, is Top Management and stays first;
--     no other layer is. Going outward a layer never does more than the layers inside it.
--   * A person's layer decides what they may do: profiles.role follows the layer's tier, so every
--     existing rule (who sees and assigns what) keeps reading the role. No layer: not placed yet
--     (the tray); their role stays as it was.
--   * A manager is nearer the centre than the people who report to them: on an inner layer when
--     both have one, otherwise of a higher rank, as before layers.
--   * One owner (the earliest Top Management account to start with). The owner stays active and in
--     the centre, and only the owner moves people into or out of Top Management. Ownership changes
--     hands only through transfer_ownership.
--   * Departments group people across the chart, with at most one lead each. They don't change who
--     sees which task.
--
-- Layers, places and departments change only through the functions below; through the Data API the
-- tables are read-only and profiles' new columns can be read, not written. Everyone active reads them.
--
-- Rebuilt from their latest versions: check_rank (20261016180729_init.sql) and deactivate_user
-- (20261017171739_checklists_and_time.sql). A later change to either must be carried over here.

-- Layers ---------------------------------------------------------------------------------------

create table public.levels (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 40),
  position int not null unique, -- 0 is the centre; save_levels rewrites them to the list's order
  tier text not null check (tier in ('top_management', 'manager', 'employee')), -- the role its people get
  created_at timestamptz not null default now()
);
insert into public.levels (name, position, tier) values
  ('Top management', 0, 'top_management'),
  ('Middle management', 1, 'manager'),
  ('Lower management', 2, 'employee');

-- Each person's place: their layer (null: the tray), where their face was dropped on its ring, in
-- degrees (null: the automatic layout), and whether they are the owner. A removed layer only ever
-- had deactivated people left on it (save_levels checks), and they simply lose it.
alter table public.profiles
  add column level_id uuid references public.levels (id) on delete set null,
  add column orbit_angle real check (orbit_angle >= 0 and orbit_angle < 360),
  add column is_owner boolean not null default false;
create index on public.profiles (level_id);
create unique index profiles_one_owner on public.profiles (is_owner) where is_owner;

-- Readable like the rest of a profile (since Phase 9 the grant is per column). There is no update
-- grant: they change only through move_people and transfer_ownership.
grant select (level_id, orbit_angle, is_owner) on public.profiles to authenticated;

-- Everyone onto the seeded layer for their role, and the earliest active Top Management account
-- becomes the owner. Done before the new guard below exists, and the old one doesn't watch these
-- columns: every place here follows from a role the rank rule already allowed.
update public.profiles p set level_id = l.id from public.levels l where l.tier = p.role;
update public.profiles set is_owner = true
where id = (select id from public.profiles where role = 'top_management' and deactivated_at is null
  order by created_at, id limit 1);

-- Departments ----------------------------------------------------------------------------------

create table public.departments (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 40),
  created_at timestamptz not null default now()
);
create unique index departments_name on public.departments (lower(name));

-- Kept when someone is deactivated, so history stays; the org chart lists active people only.
create table public.department_members (
  department_id uuid not null references public.departments (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  is_lead boolean not null default false,
  primary key (department_id, user_id)
);
create index on public.department_members (user_id);
create unique index department_members_one_lead on public.department_members (department_id) where is_lead;

-- The profile guard ----------------------------------------------------------------------------

-- Before each change to a person's role, manager, layer, ownership or activity: the layer sets the
-- role, Top Management reports to no one, and the owner rules. (No signed-in user means the
-- dashboard or a migration: the owner rules don't limit them, the owner's own place still holds.)
-- Who reports to whom is checked after the statement, by check_place below.
create or replace function private.check_rank() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- An unknown layer is left to its foreign key to refuse.
  if new.level_id is not null then
    new.role := coalesce((select tier from public.levels where id = new.level_id), new.role);
  end if;
  if new.role = 'top_management' then
    new.manager_id := null;
  end if;
  if tg_op = 'UPDATE' and (select auth.uid()) is not null
     and 'top_management' in (old.role, new.role)
     and (new.role, new.level_id) is distinct from (old.role, old.level_id)
     and not exists (select 1 from public.profiles
       where id = (select auth.uid()) and is_owner and deactivated_at is null) then
    raise exception using errcode = '42501', message = 'Only the owner moves people into or out of Top management.';
  end if;
  if new.is_owner and (new.deactivated_at is not null
     or (select position from public.levels where id = new.level_id) is distinct from 0) then
    raise exception using errcode = '22023', message = 'The owner stays in the centre. Hand over ownership first.';
  end if;
  return new;
end $$;
drop trigger check_rank on public.profiles;
create trigger check_rank before insert or update of role, manager_id, level_id, is_owner, deactivated_at
  on public.profiles for each row execute function private.check_rank();

-- Whether p_manager may lead p_person: active, and nearer the centre. With both on a layer that is
-- an inner layer; otherwise (someone not placed yet) a higher rank, as before layers. Positions only
-- grow outward and ranks never grow outward, so no chain can loop.
create function private.is_above(p_manager uuid, p_person uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1
    from public.profiles m
    join public.profiles p on p.id = p_person
    left join public.levels ml on ml.id = m.level_id
    left join public.levels pl on pl.id = p.level_id
    where m.id = p_manager and m.deactivated_at is null
      and case when ml.id is not null and pl.id is not null then ml.position < pl.position
        else private.rank(m.role) > private.rank(p.role) end)
$$;

-- Who reports to whom, checked after the whole statement rather than row by row: move_people lands a
-- move with its knock-on changes (or their undo) as one statement, in any order, and only the end
-- result has to hold. Someone active needs a manager above them, and nobody active may report to
-- them from their own layer or further in.
create function private.check_place() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.deactivated_at is null and new.manager_id is not null and not private.is_above(new.manager_id, new.id) then
    raise exception using errcode = '23514', message = 'Choose a manager who ranks above this person.';
  end if;
  if exists (select 1 from public.profiles r
    where r.manager_id = new.id and r.deactivated_at is null and not private.is_above(new.id, r.id)) then
    raise exception using errcode = '23514', message = 'Move the people who report to this person first.';
  end if;
  return null;
end $$;
create trigger check_place after insert or update of role, manager_id, level_id on public.profiles
  for each row execute function private.check_place();

-- Reading the chart ----------------------------------------------------------------------------

-- Top Management's view of the chart: the layers (with how many active people each has), everyone
-- active with their place and departments, and the departments. Runs as the caller.
--   levels       [{id, name, position, tier, count}], centre first
--   people       [{id, full_name, avatar_path, role, level_id, manager_id, orbit_angle, is_owner,
--                 status ('active', or 'invited' until they set a password), departments: [{id, is_lead}]}]
--   departments  [{id, name}], by name
create function public.org_chart() returns jsonb
language plpgsql stable set search_path = '' as $$
begin
  if (select private.my_role()) is distinct from 'top_management' then
    raise exception using errcode = '42501', message = 'Only Top Management can see the org chart.';
  end if;
  return jsonb_build_object(
    'levels', (
      select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'position', l.position, 'tier', l.tier,
        'count', (select count(*) from public.profiles p where p.level_id = l.id and p.deactivated_at is null))
        order by l.position), '[]')
      from public.levels l),
    'people', (
      select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'full_name', p.full_name, 'avatar_path', p.avatar_path,
        'role', p.role, 'level_id', p.level_id, 'manager_id', p.manager_id, 'orbit_angle', p.orbit_angle,
        'is_owner', p.is_owner, 'status', case when p.joined_at is null then 'invited' else 'active' end,
        'departments', (
          select coalesce(jsonb_agg(jsonb_build_object('id', d.department_id, 'is_lead', d.is_lead) order by d.department_id), '[]')
          from public.department_members d where d.user_id = p.id))
        order by p.full_name, p.id), '[]')
      from public.profiles p where p.deactivated_at is null),
    'departments', (
      select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name) order by lower(d.name)), '[]')
      from public.departments d));
end $$;

-- Changing the chart ---------------------------------------------------------------------------
-- move_people and save_levels take turns (a lock only they take), so two changes saving at once
-- can't each pass on their own and together leave someone reporting outward.

-- Places people: [{user, level, manager, angle}], each person once, landing together or not at all.
-- The app sends a move with its knock-on changes, or their undo, in no particular order: one
-- statement applies them all and check_place judges the result. Each row still passes the guard (the
-- layer sets the role, the owner rules). A row may change only the angle: the app pins everyone's
-- current place on the first move. A layer of null puts the person back in the tray, with no manager
-- and no angle; anyone on the centre layer has no manager.
create function public.move_people(p_moves jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if (select private.my_role()) is distinct from 'top_management' then
    raise exception using errcode = '42501', message = 'Only Top Management can move people.';
  end if;
  if jsonb_typeof(p_moves) is distinct from 'array' then
    raise exception using errcode = '22023', message = 'Choose who to move.';
  end if;
  lock table public.levels in share row exclusive mode;
  if exists (select 1 from jsonb_to_recordset(p_moves) m ("user" uuid)
    group by m."user" having m."user" is null or count(*) > 1) then
    raise exception using errcode = '22023', message = 'Move each person once.';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_moves) m ("user" uuid, manager uuid)
    where not exists (select 1 from public.profiles p where p.id = m."user" and p.deactivated_at is null)
      or (m.manager is not null
        and not exists (select 1 from public.profiles p where p.id = m.manager and p.deactivated_at is null))) then
    raise exception using errcode = '22023', message = 'Choose active people.';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_moves) m (level uuid)
    where m.level is not null and not exists (select 1 from public.levels l where l.id = m.level)) then
    raise exception using errcode = '22023', message = 'That layer no longer exists. Reload and try again.';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_moves) m (angle real)
    where m.angle is not null and not (m.angle >= 0 and m.angle < 360)) then
    raise exception using errcode = '22023', message = 'Choose a place on the ring.';
  end if;
  begin
    update public.profiles p
    set level_id = m.level,
      manager_id = case when m.level is not null then m.manager end,
      orbit_angle = case when m.level is not null then m.angle end
    from jsonb_to_recordset(p_moves) m ("user" uuid, level uuid, manager uuid, angle real)
    where p.id = m."user";
  exception when check_violation then
    raise exception using errcode = '22023',
      message = 'That change would leave someone reporting to a person who isn''t nearer the centre.';
  end;
end $$;

-- The layers, all of them in order, centre first: [{id (null: a new layer), name, tier}]. Positions
-- follow the list. A layer left out is removed, if nobody active is on it. The centre stays first and
-- is the only Top Management layer, and no layer does more than the layers inside it. People's roles
-- follow their layer's tier, and a new order must keep every manager nearer the centre.
create function public.save_levels(p_levels jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_problem text;
begin
  if (select private.my_role()) is distinct from 'top_management' then
    raise exception using errcode = '42501', message = 'Only Top Management can change the layers.';
  end if;
  if jsonb_typeof(p_levels) is distinct from 'array' or jsonb_array_length(p_levels) = 0 then
    raise exception using errcode = '22023', message = 'Keep the centre layer.';
  end if;
  lock table public.levels in share row exclusive mode;
  with l as (
    select (e.v ->> 'id')::uuid as id, btrim(e.v ->> 'name') as name, e.v ->> 'tier' as tier, e.n - 1 as position
    from jsonb_array_elements(p_levels) with ordinality as e (v, n)
  ), r as (
    select l.*, private.rank(l.tier) as rank, lag(private.rank(l.tier)) over (order by l.position) as inner_rank from l
  )
  select case
    when bool_or(name is null or char_length(name) not between 1 and 40) then 'Give each layer a name of up to 40 characters.'
    when bool_or(rank is null) then 'Choose what each layer''s people can do.'
    when bool_or((position = 0) <> (tier = 'top_management')) then 'Only the centre layer is Top management.'
    when bool_or(rank > inner_rank) then 'A layer can''t do more than the layers inside it.'
    when count(id) <> count(distinct id)
      or bool_or(id is not null and not exists (select 1 from public.levels x where x.id = r.id))
      then 'That layer no longer exists. Reload and try again.'
    when min(id::text) filter (where position = 0) is distinct from (select x.id::text from public.levels x where x.position = 0)
      then 'The centre layer stays first.'
  end into v_problem
  from r;
  if v_problem is not null then
    raise exception using errcode = '22023', message = v_problem;
  end if;
  if exists (select 1 from public.levels x join public.profiles p on p.level_id = x.id and p.deactivated_at is null
    where not exists (select 1 from jsonb_array_elements(p_levels) v where (v ->> 'id')::uuid = x.id)) then
    raise exception using errcode = '22023', message = 'Move everyone off a layer before removing it.';
  end if;

  delete from public.levels x
  where not exists (select 1 from jsonb_array_elements(p_levels) v where (v ->> 'id')::uuid = x.id);
  update public.levels set position = -1 - position; -- out of the way first: positions are unique
  update public.levels x set name = l.name, tier = l.tier, position = l.position
  from (select (e.v ->> 'id')::uuid as id, btrim(e.v ->> 'name') as name, e.v ->> 'tier' as tier, e.n - 1 as position
    from jsonb_array_elements(p_levels) with ordinality as e (v, n)) l
  where x.id = l.id;
  insert into public.levels (name, tier, position)
  select btrim(e.v ->> 'name'), e.v ->> 'tier', e.n - 1
  from jsonb_array_elements(p_levels) with ordinality as e (v, n) where e.v ->> 'id' is null;
  -- Everyone placed goes through the guard again: their role follows their layer's tier, and
  -- check_place confirms the new order keeps every manager nearer the centre.
  begin
    update public.profiles set level_id = level_id where level_id is not null;
  exception when check_violation then
    raise exception using errcode = '22023',
      message = 'That change would leave someone reporting to a person who isn''t nearer the centre.';
  end;
end $$;

-- Departments: Top Management names, renames and removes them, and puts people in or out, or makes
-- one the lead (the old lead stays a member).
create function public.create_department(p_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  if (select private.my_role()) is distinct from 'top_management' then
    raise exception using errcode = '42501', message = 'Only Top Management can change departments.';
  end if;
  if char_length(btrim(coalesce(p_name, ''))) not between 1 and 40 then
    raise exception using errcode = '22023', message = 'Give the department a name of up to 40 characters.';
  end if;
  insert into public.departments (name) values (btrim(p_name)) returning id into v_id;
  return v_id;
exception when unique_violation then
  raise exception using errcode = '22023', message = 'There''s already a department with that name.';
end $$;

create function public.rename_department(p_id uuid, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if (select private.my_role()) is distinct from 'top_management' then
    raise exception using errcode = '42501', message = 'Only Top Management can change departments.';
  end if;
  if char_length(btrim(coalesce(p_name, ''))) not between 1 and 40 then
    raise exception using errcode = '22023', message = 'Give the department a name of up to 40 characters.';
  end if;
  update public.departments set name = btrim(p_name) where id = p_id;
  if not found then
    raise exception using errcode = '22023', message = 'That department no longer exists.';
  end if;
exception when unique_violation then
  raise exception using errcode = '22023', message = 'There''s already a department with that name.';
end $$;

-- Its people go with it. Removing one that is already gone changes nothing, so a retry is harmless.
create function public.delete_department(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if (select private.my_role()) is distinct from 'top_management' then
    raise exception using errcode = '42501', message = 'Only Top Management can change departments.';
  end if;
  delete from public.departments where id = p_id;
end $$;

-- p_state: out, member or lead. Locks the department first, so two people made lead at once land
-- one after the other (the second replacing the first) instead of failing.
create function public.set_department_member(p_department uuid, p_user uuid, p_state text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if (select private.my_role()) is distinct from 'top_management' then
    raise exception using errcode = '42501', message = 'Only Top Management can change departments.';
  end if;
  if p_state is null or p_state not in ('out', 'member', 'lead') then
    raise exception using errcode = '22023', message = 'Choose out, member or lead.';
  end if;
  perform 1 from public.departments where id = p_department for update;
  if not found then
    raise exception using errcode = '22023', message = 'That department no longer exists.';
  end if;
  if p_state = 'out' then
    delete from public.department_members where department_id = p_department and user_id = p_user;
    return;
  end if;
  if not exists (select 1 from public.profiles where id = p_user and deactivated_at is null) then
    raise exception using errcode = '22023', message = 'Choose an active person.';
  end if;
  if p_state = 'lead' then
    update public.department_members set is_lead = false
    where department_id = p_department and is_lead and user_id <> p_user;
  end if;
  insert into public.department_members (department_id, user_id, is_lead) values (p_department, p_user, p_state = 'lead')
  on conflict (department_id, user_id) do update set is_lead = excluded.is_lead;
end $$;

-- The owner hands ownership to another active person on the centre layer. The old owner is unmarked
-- first: there is only ever one.
create function public.transfer_ownership(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.profiles where id = (select auth.uid()) and is_owner and deactivated_at is null) then
    raise exception using errcode = '42501', message = 'Only the owner can hand over ownership.';
  end if;
  if not exists (select 1 from public.profiles p join public.levels l on l.id = p.level_id
    where p.id = p_user and p.deactivated_at is null and l.position = 0) then
    raise exception using errcode = '22023', message = 'Choose someone active in Top management.';
  end if;
  update public.profiles set is_owner = false where id = (select auth.uid());
  update public.profiles set is_owner = true where id = p_user;
end $$;

-- Deactivating someone: as before, except the owner, who hands over ownership first. Their layer and
-- departments stay with their history; the org chart lists active people only.
create or replace function public.deactivate_user(p_user uuid, p_to uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_private_owner uuid;
begin
  if (select private.my_role()) is distinct from 'top_management' then
    raise exception using errcode = '42501', message = 'Only Top Management can deactivate people.';
  end if;
  if p_user = (select auth.uid()) then
    raise exception using errcode = '22023', message = 'You can''t deactivate yourself.';
  end if;
  if not exists (select 1 from public.profiles where id = p_user and deactivated_at is null) then
    raise exception using errcode = '22023', message = 'This person is already deactivated.';
  end if;
  if exists (select 1 from public.profiles where id = p_user and is_owner) then
    raise exception using errcode = '22023', message = 'The owner can''t be deactivated. Hand over ownership first.';
  end if;
  if p_to = p_user or not exists (select 1 from public.profiles where id = p_to and deactivated_at is null) then
    raise exception using errcode = '22023', message = 'Choose an active person to take over.';
  end if;
  v_private_owner := case when (select role from public.profiles where id = p_to) = 'top_management' then p_to
    else (select auth.uid()) end;

  update public.time_entries set minutes = private.timer_minutes(started_at) where user_id = p_user and minutes is null;
  -- Before their assignments go: taking them off a task would unassign these items.
  update public.checklist_items c
  set assignee_id = case when not t.private then p_to when t.created_by <> p_user then t.created_by else v_private_owner end
  from public.tasks t
  where t.id = c.task_id and c.assignee_id = p_user and t.status <> 'done';

  insert into public.task_assignees (task_id, user_id)
  select a.task_id, case when not t.private then p_to when t.created_by <> p_user then t.created_by else v_private_owner end
  from public.task_assignees a join public.tasks t on t.id = a.task_id
  where a.user_id = p_user and t.status <> 'done'
  on conflict do nothing;
  delete from public.task_assignees a using public.tasks t
  where t.id = a.task_id and a.user_id = p_user and t.status <> 'done';
  update public.tasks set created_by = case when private then v_private_owner else p_to end
  where created_by = p_user and status <> 'done';
  update public.profiles set manager_id = p_to where manager_id = p_user and deactivated_at is null;
  update public.profiles set deactivated_at = now() where id = p_user;
end $$;

-- Row level security and access -----------------------------------------------------------------

alter table public.levels enable row level security;
alter table public.departments enable row level security;
alter table public.department_members enable row level security;
create policy "Active people see the layers" on public.levels
  for select to authenticated using ((select private.my_role()) is not null);
create policy "Active people see the departments" on public.departments
  for select to authenticated using ((select private.my_role()) is not null);
create policy "Active people see who is in which department" on public.department_members
  for select to authenticated using ((select private.my_role()) is not null);

-- Spelled out, as Supabase stops granting new tables to the API roles on 30 Oct 2026: signed-in
-- people read, visitors get nothing, and the secret key manages the rows as on every other table.
revoke all on public.levels, public.departments, public.department_members from public, anon, authenticated;
grant select on public.levels, public.departments, public.department_members to authenticated;
grant select, insert, update, delete on public.levels, public.departments, public.department_members to service_role;

-- check_rank and deactivate_user were replaced in place and keep their grants. The new helper and
-- trigger run only inside definer code; the app calls the public ones.
revoke all on function private.is_above(uuid, uuid), private.check_place(),
  public.org_chart(), public.move_people(jsonb), public.save_levels(jsonb),
  public.create_department(text), public.rename_department(uuid, text), public.delete_department(uuid),
  public.set_department_member(uuid, uuid, text), public.transfer_ownership(uuid)
  from public, anon, authenticated;
grant execute on function public.org_chart(), public.move_people(jsonb), public.save_levels(jsonb),
  public.create_department(text), public.rename_department(uuid, text), public.delete_department(uuid),
  public.set_department_member(uuid, uuid, text), public.transfer_ownership(uuid)
  to authenticated;
