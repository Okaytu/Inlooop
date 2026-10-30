#!/bin/bash
# Before and after timings, interleaved read by read so both see the same machine load: for each
# database D (made by build.sh), D_after is D copied with the migration applied, then every read of
# perf.calls() runs on D and on D_after in turn. Prints a CSV: db, persona, read, rows, then before and
# after median ms and shared buffers.
#   PORT=54353 MIG=supabase/migrations/<file>.sql DBS="x1 h5" N=5 bash design/perf/compare.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
PROJECT="${PROJECT:-$(cd "$HERE/../.." && pwd)}"
export PGHOST=localhost PGPORT=${PORT:-54339} PGUSER=postgres
N=${N:-5}
for db in ${DBS:-x1 h5 b5 h10 b10}; do
  dropdb --if-exists "${db}_after"
  psql -X -q -d "$db" -f "$HERE/measure.sql" >/dev/null 2>&1
  createdb -T "$db" "${db}_after"
  psql -X -q -1 -v ON_ERROR_STOP=1 -d "${db}_after" -f "$PROJECT/$MIG"
  psql -X -q -d "${db}_after" -c "vacuum analyze"
  for d in "$db" "${db}_after"; do psql -X -q -d "$d" -c "delete from perf.timings where db = 'cmp'"; done
  psql -X -At -F' ' -d "$db" -c "select persona, call from perf.calls()" | while read -r persona call; do
    for d in "$db" "${db}_after"; do
      psql -X -q -v ON_ERROR_STOP=1 -d "$d" -c "select perf.run_one('cmp', '$persona', '$call', $N)" >/dev/null </dev/null
    done
  done
  for d in "$db" "${db}_after"; do
    psql -X -At -F, -d "$d" -c "select '$db', '${d#$db}' , persona, call, rows, median_ms, min_ms, shared_hit
      from perf.timings where db = 'cmp' order by call, persona"
  done
done
