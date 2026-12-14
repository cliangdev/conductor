#!/usr/bin/env bash
# Run Playwright inside the pinned official image so rendering matches CI (Linux baselines).
#   scripts/pw-docker.sh --project=visual                      check against committed baselines
#   scripts/pw-docker.sh --project=visual --update-snapshots   accept an intended visual change
#   scripts/pw-docker.sh --project=a11y
# Builds the app in the container (same env as CI: mock API URL, port 3100) and serves it with `next start`.
# Linux node_modules and .next live in named Docker volumes, so the host's copies are never touched.
set -euo pipefail

cd "$(dirname "$0")/.."
FRONTEND_DIR="$(pwd)"
REPO_ROOT="$(cd .. && pwd)"

# Keep the image tag in step with the installed @playwright/test (and with .github/workflows/frontend-ci.yml).
INSTALLED="$(node -p "require('@playwright/test/package.json').version" 2>/dev/null || true)"
[ -n "$INSTALLED" ] || { echo "pw-docker: run 'npm ci' first (cannot read @playwright/test version)" >&2; exit 1; }
IMAGE="mcr.microsoft.com/playwright:v1.62.0-noble"
IMAGE_VERSION="${IMAGE#*:v}"; IMAGE_VERSION="${IMAGE_VERSION%%-*}"
if [ "$INSTALLED" != "$IMAGE_VERSION" ]; then
  echo "pw-docker: installed @playwright/test is $INSTALLED but this script pins image $IMAGE." >&2
  echo "Update IMAGE here and the container image in .github/workflows/frontend-ci.yml together, then regenerate baselines." >&2
  exit 1
fi

# The repo root is mounted because @cliangdev/creative-render is a file:../conductor-creative dependency.
# Runs as root so the volumes are writable; test output and baselines are chowned back to the host user at exit.
docker run --rm --ipc=host \
  -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" \
  -e NEXT_PUBLIC_API_URL=http://api.mock.test \
  -e PW_BASE_URL=http://localhost:3100 \
  -e CI=1 \
  -v "$REPO_ROOT":/work \
  -v conductor-fe-node-modules:/work/conductor-frontend/node_modules \
  -v conductor-fe-next:/work/conductor-frontend/.next \
  -w /work/conductor-frontend \
  "$IMAGE" bash -c '
    set -e
    fix() { chown -R "$HOST_UID:$HOST_GID" tests/e2e/__screenshots__ test-results playwright-report next-start.log 2>/dev/null || true; }
    trap fix EXIT
    npm ci --no-audit --no-fund --loglevel=error
    npm run build
    npx next start -p 3100 > next-start.log 2>&1 &
    npx --yes wait-on@8 http://localhost:3100/login --timeout 60000
    npx playwright test "$@"
  ' pw-docker "$@"
