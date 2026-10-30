# The test company (plan of 23 Oct 2026, Phase 2)

50 test people on `@seed.inloop.test` and about 440 tasks over the last 90 days, loaded through the app's
own database functions, so the history, chat lines, bell rows and over-time rows are the real ones.
Real people are never in it: the loader refuses to commit if one of them is on a test task, got a bell
row, or had their place, leave or departments changed, or if a test person has a device for pop-ups.

| File | What it is |
|---|---|
| `seed.ts` | The generator. Deterministic: `--seed` (20261024), `--now` (the clock minus 5 minutes), `--tasks` (440). Writes `out/` (gitignored) |
| `player.sql` | The loader's fixed part, written into `out/seed.sql` after the story's events |
| `out/seed.sql` | The load: one transaction. Guards, places, the replay, the final pass, checks, commit |
| `out/accounts.json`, `out/local-accounts.sql` | The 50 accounts, for `accounts.ts` (live) and the harness |
| `out/accounts.md` | Who's who, with what to look for in each person |
| `out/facts.json` | Per task: people, Got it times, every hand-in, approval, send-back, reopen and extension with who and why, planned and logged minutes. The KPI phase's oracle |
| `accounts.ts` | `up` / `files` / `down` for the live accounts (secret key; test domain only) |
| `cleanup.sql` | Takes the test company's data out, by email domain |
| `rehearse.sql` | The rehearsal on the throwaway local database |

## How the load works

`out/seed.sql` runs as `postgres` in one transaction (psql stops at the first error, and nothing stays):

1. **Guards:** the 50 accounts exist; no test data yet; an owner; the 3 standard layers; no department
   with a test name; no test person with a device.
2. **Places:** the 3 directors go to the centre with nobody signed in (from the app only the owner moves
   people into Top management, and the seed never acts as a real person). Then Rajesh places the other
   47 with `move_people` and makes the 9 departments with `create_department` / `set_department_member`.
3. **The replay**, in time order: each event signs in as its person (`request.jwt.claims` and
   `role authenticated`, as `supabase/tests/rls.sql` does) and calls the real function: `create_task`,
   `set_planned_time`, Got it, status changes, `reopen_task`, `ask_for_update`, `send_message` (with an
   edit or delete in the same event: the 15 minutes run on the real clock), `mark_task_read`, the bell's
   mark-all-read, `update_task` (first, earlier or no due date only), `extend_due_date`, checklist and time
   functions, `start_timer` (now only), stars, `bin_task` / `restore_task`, `set_away`, `deactivate_user`.
   The 09:00 reminder rows (`due_in_2_days`, `due_soon`, `overdue`) are written as the job would have,
   at 09:00 of each day. Signed out again, every `timestamptz` column of every table with a `task_id`
   (found in the catalog, so new columns are covered) is moved back to the event's time, as are the
   task's `created_at` and `update_asked_at`. **Any refused event stops everything and names the event.**
4. **Final pass:** `updated_at`, `completed_at` and `deleted_at` from the story, with the tasks table's
   own triggers off for that one statement.
5. **Checks before commit:** every task ends as the story says; nothing is stamped now or later; no real
   person in any person column of any test task's rows; nothing this transaction wrote is outside the test
   company (by `xmin`); no real person got a bell row; real places, leave and departments unchanged (md5);
   no devices. Then a summary.

## Rehearse (local only)

```sh
node design/seed/seed.ts
EXTRA=design/seed/rehearse.sql SKIP_RLS=1 bash design/phase10/pg-harness/run.sh
```

The harness (port 54339, one run at a time) makes stand-ins for the 4 real people (Nit the owner with 3
devices, Varun in Top management, Parth and Neet in Lower management) and 3 real tasks, counts pop-up
calls, loads, and checks: no pop-up calls (and one for a real message, as a control), Top management's
`task_list()` under 500 rows, Kavita's `team_overview()` and her team's 15 deadlines, only Kavita flagged
(`team_dashboard().review_flags`), Harpreet's work made late by review (`person_kpis`), unread bells, the
timings (`EXPLAIN ANALYZE`), five chats as text; then `cleanup.sql` and a second load. It ends with
`Rehearsal: all checks passed`. `bash design/phase10/pg-harness/run.sh` alone still runs `rls.sql`.

## Live (with the owner, at a quiet hour; S2)

1. Add `SEED_PASSWORD=<16+ random characters>` to `.env.local` (never in chat or git).
2. Generate on the day of the load, then make the accounts and load:

```sh
node design/seed/seed.ts
node --env-file=.env.local design/seed/accounts.ts up
PGPASSWORD="$(node --env-file=.env.local -p process.env.SUPABASE_DB_PASSWORD)" \
  psql "$(cat supabase/.temp/pooler-url)" -X -v ON_ERROR_STOP=1 -f design/seed/out/seed.sql
```

It prints `Test company loaded…` and `All seed checks passed.` (a few minutes). If anything is refused,
it stops with `Seed event N was refused: …` and nothing is changed. The session pooler is used (not
`supabase db query --linked`), as for `rls.sql`.

3. Look around in a **private window** only: signing in on the normal browser moves its device to the
   test person, and signing out turns its pop-ups off.

The data goes stale: overdue counts grow and the 09:00 job keeps reminding test people. To refresh,
reseed (below).

## Reseed or remove

```sh
node --env-file=.env.local design/seed/accounts.ts files     # Storage first
PGPASSWORD="$(node --env-file=.env.local -p process.env.SUPABASE_DB_PASSWORD)" \
  psql "$(cat supabase/.temp/pooler-url)" -X -v ON_ERROR_STOP=1 -f design/seed/cleanup.sql
# reseed:  node design/seed/seed.ts, then psql … -f design/seed/out/seed.sql as above
# remove:  node --env-file=.env.local design/seed/accounts.ts down
```

`cleanup.sql` first warns about any real person who reports to a test person (they lose their manager
when the accounts go; place them again). It deletes the test people's tasks with everything on them,
their footprints on other tasks, their bell rows, devices and department places, the departments only they
were in, and resets their leave and deactivation so the same seed loads again. Run it at a quiet hour:
deletes reach every open tab.
