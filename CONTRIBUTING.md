# Contributing

Read `AGENTS.md`, `SPEC.md`, and the relevant runbook/skill before changing
Worker or deployment behavior. Keep the Worker default-deny and local checks
credential-free. Add focused tests for changed behavior.

Before proposing changes, run `npm ci` and `npm run check`. In the pull request,
record exact checks, failures/skips, security and deployment effects, required
configuration, rollback implications, skill provenance changes, and
assumptions. Do not run deployment or provisioning commands without separate
explicit approval.

Do not include secrets or sensitive logs in commits or public issues. See
`SECURITY.md` for responsible reporting guidance.
