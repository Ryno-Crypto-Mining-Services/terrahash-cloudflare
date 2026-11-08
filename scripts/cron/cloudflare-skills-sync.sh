#!/usr/bin/env bash
# Cron entry point for the nightly Cloudflare skill sync.
#
# Hermes resolves a cron job's script inside $HERMES_HOME/scripts/ only, so
# this launcher lives there and runs the real implementation from the
# terrahash-cloudflare checkout.
#
# It prints nothing of its own: the sync script is silent when there is
# nothing to do, which is what keeps a quiet night quiet. The exit code is
# the sync script's, so a failure surfaces as a cron error.
#
# Override the checkout with TERRAHASH_CLOUDFLARE_REPO if it moves.
#
# This file is the source of truth; scripts/nightly-sync-cloudflare-skills.sh
# deploys a copy to $HERMES_HOME/scripts/ on every run, so the deployed
# launcher cannot drift from the repository.

set -euo pipefail

REPO="${TERRAHASH_CLOUDFLARE_REPO:-/opt/data/projects/terrahash-cloudflare}"
TARGET="${REPO}/scripts/nightly-sync-cloudflare-skills.sh"

if [ ! -x "${TARGET}" ]; then
  echo "ERROR: sync script not found or not executable: ${TARGET}" >&2
  exit 1
fi

exec bash "${TARGET}" "$@"
