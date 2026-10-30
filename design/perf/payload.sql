-- What the main page and the top bar's search ship per reader (JSON as the database returns it; the
-- page's RSC payload carries the same fields): the whole task list, its descriptions and checklists,
-- and the search's cut-down copy (searchData in app/(app)/actions.ts).
\set QUIET on
create temp table payload (who text, rows int, list_kb int, descriptions_kb int, checklists_kb int, search_kb int, bell_kb int);
grant insert on payload to authenticated;
do $$
declare
  r record;
begin
  for r in select key, email from perf.persona loop
    perform set_config('request.jwt.claims', json_build_object('sub', (select id from public.profiles where email = r.email))::text, true);
    perform set_config('role', 'authenticated', true);
    insert into payload
    select r.key, count(*), sum(octet_length(to_jsonb(t)::text)) / 1024, sum(octet_length(t.description)) / 1024,
      sum(octet_length(t.checklist::text)) / 1024,
      sum(octet_length(jsonb_build_object('id', t.id, 'title', t.title, 'description', t.description, 'tags', t.tags, 'status', t.status, 'priority', t.priority,
        'start_date', t.start_date, 'due_date', t.due_date, 'completed_at', t.completed_at, 'created_by', t.created_by,
        'assignees', t.assignees)::text)) / 1024,
      (select octet_length(public.my_notifications()::text) / 1024)
    from public.task_list() t;
    perform set_config('role', 'none', true);
  end loop;
end $$;
\set QUIET off
select current_database() as db, * from payload order by who;
