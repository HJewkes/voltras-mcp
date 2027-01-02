#!/usr/bin/env bash
# Install Chromium's system packages in CI, stopping and retrying a stalled apt
# (VW-1187). It takes 10 to 30 seconds, but a stalled mirror once held it past 15
# minutes. `timeout` runs as root because an unprivileged one cannot stop apt.
set -uo pipefail

limit="${INSTALL_DEPS_LIMIT_SECONDS:-120}"
repair_limit=60

for attempt in 1 2 3; do
  sudo env "PATH=$PATH" timeout --kill-after=10 "$limit" \
    npx playwright-core install-deps chromium && exit 0
  echo "::warning::install-deps attempt $attempt failed or ran past $limit s"
  # apt may have been stopped part way through a package.
  sudo timeout --kill-after=10 "$repair_limit" dpkg --configure -a || true
done
exit 1
