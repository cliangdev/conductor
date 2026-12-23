#!/usr/bin/env python3
"""Added server time of the "changed since you reviewed" flags on GET .../work-items/{id}/reviews (COND-194, TP-113).

Method (fixed, so nobody tunes it after seeing numbers):
  * two Work Items of the same shape: 10 documents, 3 reviewers, then 5 changed / 2 added / 2 removed documents;
    on the second, reviews.documents_snapshot_at is set to NULL so no flags are computed
  * per run: restart the backend, send 100 "cold" requests (alternating the two items), then 500 uncounted
    warm-up requests to each item, then 100 measured pairs, interleaved, swapping which item goes first each pair
  * time = the `app;dur` of the Server-Timing header; added p95 = p95 with flags - p95 without
  * the run passes when the added p95 is <= 50 ms; the script exits 1 if any run fails. Every run is printed.

Needs the local compose stack's database and backend, started from this checkout:
    COMPOSE_PROJECT_NAME=cond194 docker compose up -d --build --wait db backend
    COMPOSE_PROJECT_NAME=cond194 ./scripts/review-flags-timing.py --runs 3
    COMPOSE_PROJECT_NAME=cond194 docker compose down -v

Refuses any API URL that is not localhost / 127.0.0.1. The database is reached only through
`docker compose -p $COMPOSE_PROJECT_NAME exec db psql`, i.e. that project's own Postgres container.
See docs/performance.md.
"""
import argparse, json, math, os, re, subprocess, sys, time, uuid
import urllib.parse, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LIMIT_MS = 50
APP = re.compile(r"app;dur=([\d.]+)")


def sh(args, **kw):
    return subprocess.run(args, cwd=ROOT, check=True, capture_output=True, text=True, **kw).stdout


def psql(project, sql):
    return sh(["docker", "compose", "-p", project, "exec", "-T", "db", "psql", "-U", "conductor", "-d", "conductor",
               "-v", "ON_ERROR_STOP=1", "-tA", "-c", sql]).strip()


def call(base, method, path, token=None, body=None):
    req = urllib.request.Request(base + path, method=method, data=json.dumps(body).encode() if body is not None else None)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    with urllib.request.urlopen(req) as resp:
        raw = resp.read()
        return (json.loads(raw) if raw else None), resp.headers.get("Server-Timing", "")


def login(base, email):
    return call(base, "POST", "/api/v1/auth/local", body={"email": email, "password": "conductor"})[0]["accessToken"]


def build_item(base, project, token, reviewers, project_id, title):
    wi = "/api/v2/projects/%s/work-items" % project_id
    item = call(base, "POST", wi, token, {"title": title, "type": "PRD", "workflow": "ENGINEERING"})[0]["id"]
    wi += "/" + item
    hashes = {}

    def save(name, content):
        body = {"content": content, "contentType": "text/markdown"}
        if name in hashes:
            body["baseContentHash"] = hashes[name]
        hashes[name] = call(base, "PUT", wi + "/documents/" + name, token, body)[0]["contentHash"]

    for d in range(10):
        save("doc%d.md" % d, "content %d\n" % d)
    for r in reviewers:
        call(base, "POST", wi + "/reviewers", token, {"userId": r["id"]})
    for r in reviewers:
        call(base, "POST", wi + "/reviews", r["token"], {"verdict": "APPROVED"})
    for d in range(5):
        save("doc%d.md" % d, "content %d edited\n" % d)
    for a in range(2):
        save("added%d.md" % a, "new\n")
    psql(project, "UPDATE documents SET deleted_at = now() WHERE work_item_id = '%s' AND filename IN ('doc8.md','doc9.md')" % item)
    return item


def setup(base, project):
    tag = uuid.uuid4().hex[:8]
    admin = login(base, "admin-%s@timing.local" % tag)
    project_id = call(base, "POST", "/api/v1/projects", admin, {"name": "Timing " + tag, "description": "t"})[0]["id"]
    reviewers = []
    for r in range(3):
        email = "rev%d-%s@timing.local" % (r, tag)
        token = login(base, email)
        uid = psql(project, "SELECT id FROM users WHERE email = '%s'" % email)
        psql(project, "INSERT INTO project_members (id, project_id, user_id, role, joined_at) VALUES "
                      "('%s', '%s', '%s', CAST('REVIEWER' AS member_role), now())" % (uuid.uuid4(), project_id, uid))
        reviewers.append({"id": uid, "token": token})
    flagged = build_item(base, project, admin, reviewers, project_id, "with flags")
    plain = build_item(base, project, admin, reviewers, project_id, "without flags")
    psql(project, "UPDATE reviews SET documents_snapshot_at = NULL WHERE work_item_id = '%s'" % plain)
    return project_id, flagged, plain, admin


def restart(base, project):
    sh(["docker", "compose", "-p", project, "restart", "backend"])
    for _ in range(120):
        try:
            urllib.request.urlopen(base + "/api/v1/health", timeout=2).read()
            return
        except Exception:
            time.sleep(2)
    sys.exit("backend did not come back after restart")


def timed(base, token, path):
    _, timing = call(base, "GET", path, token)
    m = APP.search(timing)
    if not m:
        sys.exit("no app;dur in Server-Timing: %r" % timing)
    return float(m.group(1))


def pct(values, p):
    s = sorted(values)
    return s[max(0, math.ceil(p * len(s)) - 1)]


def stats(values):
    return "p50=%g p95=%g max=%g" % (pct(values, .5), pct(values, .95), max(values))


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--api-url", default="http://localhost:8090")
    ap.add_argument("--runs", type=int, default=3)
    args = ap.parse_args()
    base = args.api_url.rstrip("/")
    if urllib.parse.urlparse(base).hostname not in ("localhost", "127.0.0.1"):
        sys.exit("refusing %s: only localhost / 127.0.0.1 is allowed" % base)
    project = os.environ.get("COMPOSE_PROJECT_NAME")
    if not project:
        sys.exit("set COMPOSE_PROJECT_NAME to the local compose project that owns the db and backend")
    psql(project, "SELECT 1")

    project_id, flagged, plain, admin = setup(base, project)
    path = lambda item: "/api/v2/projects/%s/work-items/%s/reviews" % (project_id, item)
    failures = 0
    for run in range(1, args.runs + 1):
        restart(base, project)
        cold_with, cold_without = [], []
        for i in range(50):
            cold_with.append(timed(base, admin, path(flagged)))
            cold_without.append(timed(base, admin, path(plain)))
        for _ in range(500):
            timed(base, admin, path(flagged))
            timed(base, admin, path(plain))
        with_, without = [], []
        for i in range(100):
            order = (flagged, plain) if i % 2 == 0 else (plain, flagged)
            for item in order:
                (with_ if item == flagged else without).append(timed(base, admin, path(item)))
        added = pct(with_, .95) - pct(without, .95)
        ok = added <= LIMIT_MS
        failures += 0 if ok else 1
        print("run %d load=%s" % (run, os.getloadavg()[0]))
        print("  cold (first 100 after start)  with flags %s | without %s" % (stats(cold_with), stats(cold_without)))
        print("  measured (100 pairs)          with flags %s | without %s" % (stats(with_), stats(without)))
        print("  added p95 = %g ms -> %s" % (added, "PASS" if ok else "FAIL (limit %d ms)" % LIMIT_MS))
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
