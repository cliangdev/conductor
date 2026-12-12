#!/usr/bin/env bash
# COND-138 TP-203: Project Docs and wiki pages with history survive the storage backfill (AC-P0-2, AC-P0-9).
# Local docker compose stack ONLY (default project name cond138-journeys-e2, backend on :8090).
#   1. backend with the row copy ON (the default): seed docs and pages with several versions, record searches and texts
#   2. restart the backend with row copy OFF and backfill ON (compose.backfill-on.yml)
#   3. wait for the in-app `project-doc-wiki-storage-backfill` job to report remaining=0 on all four tables
#   4. SQL: the content columns hold 0 bytes; the same searches and every version read as before; History in the browser
# The job is waited for, not called: POST /internal/v1/scheduler/jobs/{job} accepts only a Google-signed OIDC token
# (SchedulerTokenVerifier), which a local stack cannot mint; in-app mode fires the same job body from its own timer.
# Restore: an EXIT trap puts the backend back with docker-compose.yml alone (row copy ON). That resets any other compose
# override you had on this project (for example compose.row-copy-off.yml): re-apply it after the run.
# Usage: tp203-backfill.sh [scratch-dir]   (needs the stack up; leaves it running in the row-copy-ON configuration)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../../.." && pwd)"
P="${COMPOSE_PROJECT:-cond138-journeys-e2}"
BACKEND="${BACKEND:-http://localhost:8090}"
SCRATCH="${1:-$(mktemp -d)}"
SEED="$SCRATCH/tp203-seed.json"
export BACKEND

dc() { docker compose -p "$P" -f "$ROOT/docker-compose.yml" "$@"; }
dc_off() { dc -f "$HERE/compose.backfill-on.yml" "$@"; }
sql() { dc exec -T db psql -U conductor -d conductor -At -c "$1"; }

wait_healthy() {
  for _ in $(seq 1 60); do curl -sf -m 3 "$BACKEND/api/v1/health" >/dev/null && return 0; sleep 3; done
  echo "backend did not become healthy" >&2; return 1
}

# One row per content column group: bytes held in rows, then rows still holding any text.
content_report() {
  sql "select 'project_docs', coalesce(sum(octet_length(content)),0), count(*) filter (where content is not null) from project_docs
       union all select 'doc_versions', coalesce(sum(octet_length(content)),0), count(*) filter (where content is not null) from doc_versions
       union all select 'knowledge_pages', coalesce(sum(octet_length(frontmatter::text) + octet_length(body)),0), count(*) filter (where frontmatter is not null or body is not null) from knowledge_pages
       union all select 'knowledge_page_revisions', coalesce(sum(octet_length(frontmatter::text) + octet_length(body)),0), count(*) filter (where frontmatter is not null or body is not null) from knowledge_page_revisions"
}

echo "== 1. row copy ON: seed"
dc up -d --no-deps backend >/dev/null
wait_healthy
node "$HERE/tp203-backfill.mjs" seed "$SEED"
echo "-- content columns before the backfill (table|bytes|rows with text):"
BEFORE="$(content_report)"; echo "$BEFORE"
if ! echo "$BEFORE" | awk -F'|' '{s+=$2} END {exit !(s>0)}'; then echo "FAIL: seed left no text in the rows, so the backfill would have nothing to move"; exit 1; fi

# Any exit from here on (failed backfill, failed browser step, Ctrl-C) leaves the stack in the default configuration.
trap 'dc up -d --no-deps backend >/dev/null 2>&1 || echo "WARNING: could not restore the backend; run: docker compose -p $P up -d --no-deps backend" >&2' EXIT

echo "== 2. row copy OFF, backfill ON: restart"
# The job's lease row (kept in the database across restarts) keeps it from starting again within its minimum spacing
# of the previous start, which on a repeated run is a previous run of this very journey. Clearing it stands in for
# the next scheduler tick being allowed.
sql "delete from scheduled_job_lease where job_name = 'project-doc-wiki-storage-backfill'" >/dev/null
dc_off up -d --no-deps backend >/dev/null
wait_healthy

echo "== 3. wait for project-doc-wiki-storage-backfill to report remaining=0 on all four tables"
DONE=0
for _ in $(seq 1 100); do
  LINES="$(dc logs --no-log-prefix backend 2>&1 | grep 'project-doc-wiki-storage-backfill: table=' || true)"
  OK=1
  for t in project_docs doc_versions knowledge_pages knowledge_page_revisions; do
    LAST="$(echo "$LINES" | grep "table=$t " | tail -1 || true)"
    echo "$LAST" | grep -q 'remaining=0' || OK=0
  done
  [ "$OK" = 1 ] && { DONE=1; break; }
  sleep 5
done
echo "$LINES"
[ "$DONE" = 1 ] || { echo "FAIL: backfill did not reach remaining=0 on every table within ~500 s"; exit 1; }
# Only each table's final line counts: a transient failure that a later batch retried ends at failed=0.
for t in project_docs doc_versions knowledge_pages knowledge_page_revisions; do
  echo "$LINES" | grep "table=$t " | tail -1 | grep -q 'failed=[1-9]' && { echo "FAIL: backfill ended with failed rows on $t"; exit 1; }
done

echo "== 4. content columns hold 0 bytes"
AFTER="$(content_report)"; echo "$AFTER"
echo "$AFTER" | awk -F'|' '{ if ($2 != 0 || $3 != 0) bad=1 } END { exit bad }' || { echo "FAIL: rows still hold text"; exit 1; }
echo "bytes=0 rows=0 on all four tables"

echo "== 5. same searches, every version still reads"
node "$HERE/tp203-backfill.mjs" verify "$SEED"

echo "== 6. History in the browser"
(cd "$ROOT/conductor-frontend" && TP203_SEED="$SEED" PW_BACKEND="$BACKEND" npx playwright test project-doc-history -g TP-203 --project=e2e --output="$SCRATCH/pw-out" --reporter=line)

echo "TP-203 PASS (the EXIT trap restores the row-copy-ON backend)"
