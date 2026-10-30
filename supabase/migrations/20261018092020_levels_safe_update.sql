-- save_levels as in 20261018085948_orgchart.sql, with a WHERE on its one bare UPDATE: Supabase's API
-- refuses an UPDATE without one (pg_safeupdate), so adding a layer from the app failed. Grants stay as they were.

create or replace function public.save_levels(p_levels jsonb) returns void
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
  update public.levels set position = -1 - position where true; -- out of the way first: positions are unique (the WHERE: see the top)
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
