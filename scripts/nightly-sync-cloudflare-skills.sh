#!/usr/bin/env bash
# Nightly sync of the locally installed Cloudflare skills into this
# repository, followed by validation and a commit when something changed.
#
# This script is deliberately fail-closed:
#   - the sync must succeed and produce a hash-verified skill tree;
#   - the full `npm run check` gate must pass;
#   - only then is a commit created and pushed.
#
# It never deploys, never touches a Cloudflare account, and never pushes when
# the working tree contains unrelated changes.

set -euo pipefail

REPO="/opt/data/projects/terrahash-cloudflare"
BRANCH="main"

cd "${REPO}"

# Serialize runs so two nights cannot interleave commits.
exec 9>"${REPO}/.git/nightly-sync.lock"
if ! flock -n 9; then
  echo "Another Cloudflare skill sync is already running; skipping this tick."
  exit 0
fi

# Committer identity is set per invocation. The repository has no global
# identity configured, and the public address must not be a personal one.
export GIT_AUTHOR_NAME="Ryno Crypto"
export GIT_AUTHOR_EMAIL="276102346+ryno-crypto@users.noreply.github.com"
export GIT_COMMITTER_NAME="${GIT_AUTHOR_NAME}"
export GIT_COMMITTER_EMAIL="${GIT_AUTHOR_EMAIL}"

if [ "$(git rev-parse --abbrev-ref HEAD)" != "${BRANCH}" ]; then
  echo "Not on ${BRANCH}; refusing to sync."
  exit 1
fi

# Refuse to build on top of unrelated local edits: they must not be swept
# into an automated commit.
if [ -n "$(git status --porcelain)" ]; then
  echo "Working tree is not clean; refusing to sync."
  git status --short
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

npm run --silent skills:sync
npm run --silent check

if [ -z "$(git status --porcelain)" ]; then
  echo "No skill changes; nothing to commit."
  exit 0
fi

# The lock records which upstream commit the vendored content came from.
UPSTREAM_COMMIT="$(
  node -e '
    const lock = require("./third-party/skills.lock.json");
    const commits = [
      ...new Set(
        lock.skills
          .filter((skill) => skill.source_commit)
          .map((skill) => skill.source_commit),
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
git push --quiet origin "HEAD:${BRANCH}"

echo "Synced and pushed Cloudflare skills to ${BRANCH} at $(git rev-parse --short HEAD)."
