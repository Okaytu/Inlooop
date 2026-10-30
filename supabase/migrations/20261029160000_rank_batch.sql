-- The KPI page's Ranking reads everyone's numbers (the owner, 29 Oct 2026). One person_kpis call per
-- person meant about 50 requests queueing for the database's few connections: 4.4 s, for about 1 s of
-- work. person_kpis_many answers for many people in one call, the same JSON each, keyed by their id, so
-- the app still works out every number as each person's KPI page does (lib/kpi.ts). The app asks for 10
-- at a time, side by side.
--
-- Top Management only; person_kpis itself checks access for each person, as before.

create function public.person_kpis_many(p_people uuid[], p_from date, p_to date) returns jsonb
language plpgsql stable set search_path = '' as $$
begin
  if (select private.my_role()) is distinct from 'top_management' then
    raise exception using errcode = '42501', message = 'The ranking is for Top Management.';
  end if;
  if coalesce(cardinality(p_people), 0) > 100 then
    raise exception using errcode = '22023', message = 'Ask for at most 100 people at a time.';
  end if;
  return (
    select coalesce(jsonb_object_agg(p.id, public.person_kpis(p.id, p_from, p_to)), '{}')
    from (select distinct unnest(p_people) as id) p
  );
end $$;
revoke all on function public.person_kpis_many(uuid[], date, date) from public, anon, authenticated;
grant execute on function public.person_kpis_many(uuid[], date, date) to authenticated;
