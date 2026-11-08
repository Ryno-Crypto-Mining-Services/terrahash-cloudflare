# Cloudflare skill sync

The `cloudflare` and `cloudflare-one` skills are vendored from the Cloudflare
skills that are installed in the local skill library. This runbook describes
how the vendored copy is produced, refreshed, and verified.

## What is vendored

`.agents/skills/cloudflare/` and `.agents/skills/cloudflare-one/` hold the
upstream `cloudflare/skills` content for those two skills, plus this
repository's own safety edits. The remaining skills in `.agents/skills/` are
vendored by hand and are not touched by the sync.

## Refresh the vendored copy

```sh
npm run skills:sync
```

The sync is content-addressed rather than version-addressed:

1. It reads the skill payload from the local skill library.
2. It identifies the upstream `cloudflare/skills` commit whose blobs that
   payload corresponds to, verifying every file by git blob SHA.
3. It installs the upstream content, applies this repository's overlays, and
   rewrites `third-party/skills.lock.json` with the SHA-256 of every installed
   file.
4. It records the upstream commit, tree SHA, and blob SHAs of each vendored
   skill in `third-party/skills.upstream/<skill>.json`, and points the
   manifest at that file.

The upstream git object identifiers live in their own per-skill files rather
than inline in the manifest. A git object id is a 40-character string, and the
legacy Cloudflare API token detector in the repository secret scan treats any
40-character token within 40 characters of the word "cloudflare" as a
credential. The skill name and source path both contain that word, so keeping
the identifiers in a file whose content never does removes the false positive
without weakening the detector. `npm run skills:check` enforces this.

The sync fails closed. It refuses to write anything when the library payload
matches no reviewed upstream commit, when the resolved commit is not a
descendant of the pinned commit, or when a downloaded blob does not match the
tree it came from. Nothing it downloads is executed, and it performs no
account, API, DNS, tunnel, identity, or deployment operation.

Set `SKILL_LIBRARY_ROOT` to point at a different library checkout. The sync
uses the ambient GitHub credential when one is available; without one it
stays within the anonymous API rate limit.

## Repository-local safety edits

Local edits are declarative overlay files under `third-party/skill-overlays/`,
never ad-hoc edits to a vendored file. Each skill has:

- `preamble.md`: text inserted after the skill's H1 heading, stating that this
  repository's `AGENTS.md`, `SPEC.md`, approved contracts, and default-deny
  policies take precedence, and that the skill authorizes nothing.
- `references/skill-feedback.md`: replaces the upstream file so a public
  issue requires explicit approval of the final exact text.
- `provenance.json`: the `local_modifications` and `limitations` text recorded
  in the lock manifest.

Vendored content is therefore a pure function of the upstream commit and the
overlay, so a re-sync is reproducible and the diff stays reviewable.

The sync also rewrites links that point at sibling upstream skills, because
those siblings are not vendored here and the relative path would not resolve.
The link points at the pinned upstream location instead.

## Nightly refresh

A scheduled job runs `scripts/nightly-sync-cloudflare-skills.sh` every night.
The runner:

1. Refuses to run on a dirty working tree, on a branch other than `main`, or
   while another run holds the lock.
2. Runs the sync and the full `npm run check` gate.
3. Scans the changed files for high-signal secret material.
4. Commits and pushes only when something changed and every check passed,
   then confirms the remote serves the commit that was pushed.

It never deploys and never changes Cloudflare account state. Each run is
recorded in the profile log at `logs/cloudflare-skills-sync.log`, outside the
checkout. The job is silent when there is nothing to report.

Run it by hand with:

```sh
scripts/nightly-sync-cloudflare-skills.sh --check     # report only
scripts/nightly-sync-cloudflare-skills.sh --no-push    # commit, do not push
```

## Review an upstream change

The staged review flow is unchanged and still applies to any skill:

```sh
npm run skills:update:stage -- <full-40-character-cloudflare-skills-commit>
```

It downloads candidate files to the ignored `.skills-review/<sha>/` directory
and prints diffs. It never replaces or activates the checked-in skill files.
Review the content, then adopt it and update the lock and hashes.

## Verify

```sh
npm run skills:check
```

This validates the frontmatter, skill names, local links, and the SHA-256 of
every vendored file against `third-party/skills.lock.json`. It runs offline
and proves only what is checked in; it does not prove upstream freshness.
