#!/bin/bash
# Rebuild the test company on the live site, so it matches today's app (the owner, 26 Oct: it was
# generated before Critical priority existed, so no test task was Critical). Removes the test people's
# data, generates a fresh story dated now, and loads it. The 50 accounts stay; real people are never
# touched (design/seed/README.md). From the project root:
#   bash design/qa/reseed.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
db() { PGPASSWORD="$(node --env-file=.env.local -p process.env.SUPABASE_DB_PASSWORD)" psql "$(cat supabase/.temp/pooler-url)" -X -v ON_ERROR_STOP=1 "$@"; }

echo "1/4 The test people's files in Storage"
node --env-file=.env.local design/seed/accounts.ts files

echo "2/4 Their old tasks, chats and bell rows"
db -f design/seed/cleanup.sql

echo "3/4 A fresh story, dated now (with Critical tasks)"
node design/seed/seed.ts

echo "4/4 Loading it: one transaction, all or nothing"
db -f design/seed/out/seed.sql

echo "Checking what landed"
db -At -c "select 'tasks ' || count(*) || ', critical ' || count(*) filter (where priority = 'critical')
  from public.tasks t join public.profiles p on p.id = t.created_by
  where p.email like '%@seed.inloop.test' and t.deleted_at is null"
echo "Done: the test company is rebuilt."
