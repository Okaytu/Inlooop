#!/bin/bash
# The live rollout of 24 Oct 2026: the KPI page, the team dashboard and the security fixes (database,
# then app), then the 50-person test company, then the list of real ids the persona testers may never
# touch (design/qa/kit.mjs). Stops at the first failure; every step is safe to run again.
#   bash design/qa/go-live.sh        (from the project root, with .env.local)
set -euo pipefail
cd "$(dirname "$0")/../.."
db() { PGPASSWORD="$(node --env-file=.env.local -p process.env.SUPABASE_DB_PASSWORD)" psql "$(cat supabase/.temp/pooler-url)" -X -v ON_ERROR_STOP=1 "$@"; }

echo "1/5 Database: the KPI page, the dashboard and the fixes"
supabase db push --linked --skip-vault --yes

echo "2/5 App"
vercel deploy --prod --yes
node design/qa/check-headers.mjs

echo "3/5 The 50 test accounts (createUser sends no email)"
node design/seed/seed.ts > design/seed/out/generate.log # dated now, just before the load
node --env-file=.env.local design/seed/accounts.ts up

echo "4/5 The test company: one transaction, all or nothing"
db -f design/seed/out/seed.sql

echo "5/5 The real people's and tasks' ids, for the testers' guard"
mkdir -p design/qa/out
db -At -c "select json_build_object(
  'people', (select coalesce(json_agg(id), '[]') from public.profiles where coalesce(email, '') not like '%@seed.inloop.test'),
  'tasks', (select coalesce(json_agg(t.id), '[]') from public.tasks t join public.profiles p on p.id = t.created_by
    where coalesce(p.email, '') not like '%@seed.inloop.test'))" > design/qa/out/realids.json
node -e 'const r = require("./design/qa/out/realids.json"); console.log(`guarding ${r.people.length} real people and ${r.tasks.length} real tasks`)'

echo "Done: live with the test company."
