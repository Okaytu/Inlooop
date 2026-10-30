-- One-off (T36, 24 Oct 2026): takes the "[word]" template token out of the test company's chat
-- messages. seed.ts asked its questions without the step that drops it, so a few test people's
-- messages start "[bank]The Axis statement has 2 entries…", some after an @mention. The generator is
-- fixed; this mends what is already loaded.
-- Touches only messages on the test company's tasks (made by people on @seed.inloop.test), and in
-- them only a token at the start or right after a leading @mention. One transaction, nobody signed in;
-- run again, it changes nothing. Not marked as an edit: nobody wrote it. Rehearse it on the local
-- harness only (design/phase10/pg-harness).
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';
set local request.jwt.claims = '';
create temp table fix_tokens on commit drop as
  select m.id from public.messages m join public.tasks t on t.id = m.task_id join public.profiles p on p.id = t.created_by
  where p.email ~* '@seed\.inloop\.test$' and m.kind = 'text' and m.body ~ '^(@\S+ \S+ )?\[[a-z]+\]';

update public.messages set body = regexp_replace(body, '^(@\S+ \S+ )?\[[a-z]+\]\s*', '\1')
where id in (select id from fix_tokens);

do $$
begin
  raise notice 'Fixed % test messages.', (select count(*) from fix_tokens);
end $$;
commit;
