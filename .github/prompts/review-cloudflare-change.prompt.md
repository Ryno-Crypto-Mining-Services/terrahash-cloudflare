# Review a Cloudflare change

Read `AGENTS.md`, `SPEC.md`, `docs/discovery.md`, relevant path instructions,
and applicable vendored skills. Inspect the diff, configuration inheritance,
tests, workflow permissions, and deployment effects.

Review default-deny routing, public asset isolation, request-ID trust,
credential/log exposure, outbound calls, identity boundaries, CORS, timeouts,
retry/idempotency and streaming implications, resource ownership, cost, and
rollback/stateful limits. Separate observed facts from proposed or unknown
contracts. Do not perform deployment, provisioning, or settings changes.

Run documented local checks if authorized. Report findings with paths, test
results, skipped checks, assumptions, and approval requirements. Do not claim
live Cloudflare behavior or GitHub protection settings were verified locally.
