-- A fourth priority, Critical (owner, 24 Oct 2026): Low · Medium · High · Critical. It is a priority,
-- not a difficulty. The keys are PRIORITIES in lib/types.ts. The default stays 'medium'.
--
-- The rule only gets wider, so every existing row passes. Ship this before the app: the old app never
-- sends 'critical', while a new app on the old rule fails with 23514 (the raw text reaches the person).
--
-- As 20261018083116_prism_theme.sql swaps the chat-theme check.
alter table public.tasks drop constraint tasks_priority_check,
  add constraint tasks_priority_check check (priority in ('low', 'medium', 'high', 'critical'));
