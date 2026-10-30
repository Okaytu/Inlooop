#!/bin/bash
# The scale databases, on a harness server that is already running (design/phase10/pg-harness/run.sh's
# settings, any PORT): base (stubs and migrations), x1 (the seed, design/perf/load.sql), and from x1
# h5, h10 (history: perf.scale(n, 'history')) and b5, b10 (busy: perf.scale(n, 'busy')).
# p10 (10 x the people: perf.people(10)). The migrations of $PROJECT; MIGRATIONS=n stops after the
# first n (to measure before a fix). Then, on any of them:
#   same.sql     the rows of every read before and after a migration, compared
#   compare.sh   timings before and after a migration, read by read
#   cap.sql      what the task list's 500-row cap hides;  payload.sql  what the list and search ship
# Start a server the way design/phase10/pg-harness/run.sh does (its own PORT and DATA), without its
# stop on exit:
#   initdb -D <data> -U postgres -A trust --no-sync
#   pg_ctl -D <data> -l <log> -w -o "-p 54353 -c listen_addresses=localhost -c unix_socket_directories='' -c timezone=UTC -c wal_level=logical" start
#   node design/seed/seed.ts; MIGRATIONS=24 PORT=54353 bash design/perf/build.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
PROJECT="${PROJECT:-$(cd "$HERE/../.." && pwd)}"
export PGHOST=localhost PGPORT=${PORT:-54339} PGUSER=postgres
for db in p10 b10 b5 h10 h5 x1 base; do dropdb --if-exists "$db"; dropdb --if-exists "${db}_after"; done
psql -X -q -d postgres -c "drop role if exists anon, authenticated, service_role" # stubs.sql makes them again
createdb base
psql -X -q -v ON_ERROR_STOP=1 -d base -f "$PROJECT/design/phase10/pg-harness/stubs.sql"
n=0
for f in "$PROJECT"/supabase/migrations/*.sql; do
  n=$((n + 1))
  if [ -n "${MIGRATIONS:-}" ] && [ "$n" -gt "$MIGRATIONS" ]; then break; fi
  psql -X -q -1 -v ON_ERROR_STOP=1 -d base -f "$f"
done
createdb -T base x1
psql -X -q -v ON_ERROR_STOP=1 -d x1 -f "$HERE/load.sql"
psql -X -q -v ON_ERROR_STOP=1 -d x1 -f "$HERE/scale.sql"
for mode in h:history b:busy; do
  for k in 5 10; do
    createdb -T x1 "${mode%%:*}$k"
    psql -X -q -v ON_ERROR_STOP=1 -d "${mode%%:*}$k" -c "select perf.scale($k, '${mode#*:}')" -c "vacuum analyze"
  done
done
createdb -T x1 p10
psql -X -q -v ON_ERROR_STOP=1 -d p10 -c "select perf.people(10)" -c "vacuum analyze"
# The readers, the timing functions and the long chat (after the copies, so it is one chat everywhere).
for db in x1 h5 h10 b5 b10 p10; do
  psql -X -q -v ON_ERROR_STOP=1 -d "$db" -f "$HERE/measure.sql" -c "select perf.long_chat()" -c "vacuum analyze" >/dev/null
done
