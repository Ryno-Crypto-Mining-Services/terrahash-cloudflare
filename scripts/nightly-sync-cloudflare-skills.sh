#!/usr/bin/env bash
# Nightly sync of the locally installed Cloudflare skills into this
# repository, followed by validation and a commit when something changed.
#
# This script is deliberately fail-closed:
#   - the sync must succeed and produce a hash-verified skill tree;
#   - the full `npm run check` gate must pass;
#   - the changed files must contain no secret material;
#   - only then is a commit created, pushed, and verified on the remote.
#
# It never deploys, never touches a Cloudflare account, and never pushes when
# the working tree contains unrelated changes.
#
# Usage:
#   nightly-sync-cloudflare-skills.sh [--check] [--no-push]

set -euo pipefail

REPO="${TERRAHASH_CLOUDFLARE_REPO:-/opt/data/projects/terrahash-cloudflare}"
BRANCH="main"
HERMES_HOME="${HERMES_HOME:-/opt/data}"
LOG_PATH="${HERMES_HOME}/logs/cloudflare-skills-sync.log"
LAUNCHER_SOURCE="${REPO}/scripts/cron/cloudflare-skills-sync.sh"
LAUNCHER_DEPLOY="${HERMES_HOME}/scripts/cloudflare-skills-sync.sh"

CHECK_ONLY=0
PUSH=1
for argument in "$@"; do
  case "${argument}" in
    --check) CHECK_ONLY=1 ;;
    --no-push) PUSH=0 ;;
    *) echo "ERROR: unknown argument: ${argument}" >&2; exit 2 ;;
  esac
done

log() {
  # Append to the profile log, never into the checkout.
  mkdir -p "$(dirname "${LOG_PATH}")" 2>/dev/null || true
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" >> "${LOG_PATH}" 2>/dev/null || true
}

cd "${REPO}"

# Serialize runs so two nights cannot interleave commits.
exec 9>"${REPO}/.git/nightly-sync.lock"
if ! flock -n 9; then
  log "skipped: another sync is already running"
  exit 0
fi

# Committer identity is set per invocation. The repository has no global
# identity configured, and the public address must not be a personal one.
export GIT_AUTHOR_NAME="Ryno Crypto"
export GIT_AUTHOR_EMAIL="276102346+ryno-crypto@users.noreply.github.com"
export GIT_COMMITTER_NAME="${GIT_AUTHOR_NAME}"
export GIT_COMMITTER_EMAIL="${GIT_AUTHOR_EMAIL}"

if [ "$(git rev-parse --abbrev-ref HEAD)" != "${BRANCH}" ]; then
  echo "ERROR: not on ${BRANCH}; refusing to sync." >&2
  log "error: not on ${BRANCH}"
  exit 1
fi

if [ "${CHECK_ONLY}" -eq 0 ]; then
  # Refuse to build on top of unrelated local edits: they must not be swept
  # into an automated commit.
  if [ -n "$(git status --porcelain)" ]; then
    echo "ERROR: working tree is not clean; refusing to sync." >&2
    git status --short >&2
    log "error: working tree not clean"
    exit 1
  fi

  git fetch --quiet origin "${BRANCH}"
  git rebase --quiet "origin/${BRANCH}"

  if [ ! -d node_modules ]; then
    npm ci --no-audit --no-fund
  fi

  # Normalize only the files the sync consumes, so an automated run cannot
  # reformat unrelated parts of the repository.
  npx --no-install prettier --write \
    third-party/skill-overlays \
    third-party/skills.lock.json \
    scripts/sync-cloudflare-skills.mjs >/dev/null
fi

npm run --silent skills:sync
npm run --silent check

if [ "${CHECK_ONLY}" -eq 1 ]; then
  git --no-pager diff --stat
  echo "Check-only run; nothing committed."
  exit 0
fi

# Deploy the cron launcher from the reviewed repository copy so the deployed
# launcher cannot drift from the source of truth.
if [ -f "${LAUNCHER_SOURCE}" ] && ! cmp -s "${LAUNCHER_SOURCE}" "${LAUNCHER_DEPLOY}" 2>/dev/null; then
  mkdir -p "$(dirname "${LAUNCHER_DEPLOY}")"
  cp "${LAUNCHER_SOURCE}" "${LAUNCHER_DEPLOY}"
  chmod +x "${LAUNCHER_DEPLOY}"
  log "deployed cron launcher to ${LAUNCHER_DEPLOY}"
fi

if [ -z "$(git status --porcelain)" ]; then
  # Nothing to sync. Any commit already on the branch still has to reach the
  # remote, so the checkout and origin/main stay identical after a run.
  if [ "$(git rev-list --count "origin/${BRANCH}..HEAD")" -gt 0 ]; then
    git push --quiet origin "HEAD:${BRANCH}"
    SHA="$(git rev-parse HEAD)"
    REMOTE_SHA="$(git ls-remote origin "refs/heads/${BRANCH}" | awk '{print $1}')"
    if [ "${REMOTE_SHA}" != "${SHA}" ]; then
      echo "ERROR: push did not land on origin/${BRANCH}." >&2
      log "error: push verification failed"
      exit 1
    fi
    log "pushed ${SHA} to origin/${BRANCH}"
  else
    # Nothing to sync and nothing to push: stay silent so a quiet night
    # stays quiet.
    log "no changes"
  fi
  exit 0
fi

# High-signal secret patterns only. Documentation placeholders do not match.
SECRET_PATTERN='\b(AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|sk-ant-[A-Za-z0-9-]{20,}|sk-[A-Za-z0-9]{32,}|AIza[0-9A-Za-z_-]{35}|npm_[A-Za-z0-9]{30,})\b'
CHANGED_FILES=$(git status --porcelain | awk '{print $NF}')
if [ -n "${CHANGED_FILES}" ]; then
  SECRET_HITS=$(grep -EIl "${SECRET_PATTERN}" ${CHANGED_FILES} 2>/dev/null || true)
  if [ -n "${SECRET_HITS}" ]; then
    echo "ERROR: high-signal secret material detected; nothing committed." >&2
    printf '%s\n' "${SECRET_HITS}" >&2
    log "error: secret material detected"
    exit 1
  fi
fi

# The lock records which upstream commit the vendored content came from.
UPSTREAM_COMMIT="$(
  node -e '
    const fs = require("node:fs");
    const lock = require("./third-party/skills.lock.json");
    const commits = [
      ...new Set(
        lock.skills
          .map((skill) => skill.upstream_provenance_file)
          .filter(Boolean)
          .map((file) =>
            JSON.parse(fs.readFileSync(file, "utf8")).source_commit,
          ),
      ),
    ];
    process.stdout.write(commits.join(", "));
  '
)"

COMMIT_MESSAGE="$(mktemp)"
trap 'rm -f "${COMMIT_MESSAGE}"' EXIT
{
  echo "chore(skills): sync Cloudflare skills from the installed library"
  echo
  echo "Vendored content is taken from the upstream cloudflare/skills commit"
  echo "resolved by content match: ${UPSTREAM_COMMIT}."
  echo
  echo "Repository-local safety edits are recorded in"
  echo "third-party/skill-overlays/ and the provenance manifest."
} > "${COMMIT_MESSAGE}"

git add --all
git commit --quiet -F "${COMMIT_MESSAGE}"
SHA="$(git rev-parse HEAD)"
log "committed ${SHA}"

if [ "${PUSH}" -eq 0 ]; then
  echo "Committed ${SHA:0:12}; push skipped (--no-push)."
  exit 0
fi

git push --quiet origin "HEAD:${BRANCH}"

# Confirm the remote serves the commit that was pushed.
REMOTE_SHA="$(git ls-remote origin "refs/heads/${BRANCH}" | awk '{print $1}')"
if [ "${REMOTE_SHA}" != "${SHA}" ]; then
  echo "ERROR: push did not land on origin/${BRANCH}." >&2
  log "error: push verification failed"
  exit 1
fi

echo "Synced and pushed Cloudflare skills to ${BRANCH} at ${SHA:0:12}."
log "pushed ${SHA} to origin/${BRANCH}"
