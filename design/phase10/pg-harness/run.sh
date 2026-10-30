#!/bin/bash
# Fresh throwaway Postgres on TCP $PORT, 54339 by default (the scratchpad path is too long for a Unix socket), with
# Supabase stand-ins (stubs.sql), every migration in order (each in one transaction, as db push
# does), then supabase/tests/rls.sql, then extra.sql if present. Stops the server on exit.
#   EXTRA=path/to/other.sql   run that file instead of extra.sql
#   SKIP_RLS=1                skip rls.sql (e.g. for design/seed/rehearse.sql)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
EXTRA=${EXTRA:-$HERE/extra.sql}
PROJECT="${PROJECT:-/Users/onlymec/Desktop/Very Simple TMS}"
DATA="${DATA:-$HERE/data}"
PORT=${PORT:-54339} # another port (and DATA dir) lets two runs go side by side
export PGHOST=localhost PGPORT=$PORT PGUSER=postgres PGDATABASE=inloop

pg_ctl -D "$DATA" stop -m immediate >/dev/null 2>&1 || true
rm -rf "$DATA"
initdb -D "$DATA" -U postgres -A trust --no-sync >/dev/null
pg_ctl -D "$DATA" -l "$HERE/pg.log" -w \
  -o "-p $PORT -c listen_addresses=localhost -c unix_socket_directories='' -c timezone=UTC -c wal_level=logical" start >/dev/null
trap 'pg_ctl -D "$DATA" stop -m fast >/dev/null' EXIT
createdb inloop

psql -X -q -v ON_ERROR_STOP=1 -f "$HERE/stubs.sql"
for f in "$PROJECT"/supabase/migrations/*.sql; do
  echo "migration $(basename "$f")"
  psql -X -q -1 -v ON_ERROR_STOP=1 -f "$f"
done
if [ -z "${SKIP_RLS:-}" ]; then
  echo "rls.sql:"
  psql -X -v ON_ERROR_STOP=1 -f "${RLS:-$PROJECT/supabase/tests/rls.sql}"
fi
if [ -f "$EXTRA" ]; then
  echo "$(basename "$EXTRA"):"
  psql -X -v ON_ERROR_STOP=1 -f "$EXTRA"
fi
