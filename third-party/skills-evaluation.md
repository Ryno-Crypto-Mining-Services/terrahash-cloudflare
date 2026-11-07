# Cloudflare skill evaluation

Review date: 2026-11-07. Source: official
[`cloudflare/skills`](https://github.com/cloudflare/skills), `main` commit
recorded in `third-party/cloudflare-skills.commit`. GitHub repository metadata and
the upstream README were observed at review time: approximately 3,300 stars,
343 forks, and a commit on 2026-11-06. These are repository-level signals, not
per-skill quality or security ratings. Apache-2.0 is declared at the repository
root. Selected skill files, instructions, links, and feedback resources were
read; no bundled script was executed.

## Selected

| Skill                      | Decision and relevance                                                                                                         | Safety/licensing/compatibility                                                                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workers-best-practices`   | Selected: directly supports Worker API, runtime, configuration, binding, security, and test review.                            | Required references are included; local edits explicitly override generic observability/proxy/service examples with this repository's no-logging/default-deny policy. No scripts. |
| `workers-development`      | Selected: directly supports local Worker development and troubleshooting.                                                      | No scripts; external links and local binding tooling only. Feedback instructions locally tightened to require user approval before a public issue. Apache-2.0 notice included.    |
| `cloudflare-app-bootstrap` | Selected: supports safe application setup, bindings, secrets, and first local requests.                                        | No scripts; its resource-provisioning guidance is subordinate to this repo's approval boundaries. Feedback instructions locally tightened.                                        |
| `wrangler`                 | Selected: matches the pinned Wrangler config and includes configuration, testing, secret, deployment, and rollback references. | No scripts; explicitly warns to inspect targets, versions, secrets, and rollback limits. Commands remain version-sensitive. Feedback instructions locally tightened.              |

The checked-in copies work offline as instructions. External documentation links
need connectivity and may change; `npm run skills:check` validates local files,
metadata, links, and hashes.

## Evaluated candidates and deferred scope

| Actual upstream name/reference                                   | Decision                     | Rationale                                                                                                                                                                                                       |
| ---------------------------------------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workers-profiling`                                              | Deferred                     | Useful only when performance work and observability needs are defined; no performance profile or production telemetry is in scope.                                                                              |
| `cf-cli`, `frameworks-on-cloudflare`, `nextjs-on-cloudflare`     | Deferred                     | The project intentionally uses a single Wrangler Worker and no framework. `cf-cli`/framework setup overlaps the selected Wrangler/bootstrap guidance.                                                           |
| `cloudflare` and nested product references                       | Deferred                     | Broad product-selection tree would substantially expand the vendored surface. The product catalog documents deferred services; add narrow reviewed references when an approved binding exists.                  |
| `durable-objects`, `agents-sdk` (MCP references), `basin`, `k2`  | Deferred                     | These could overlap or alter backend orchestration/state ownership. No accepted architecture or use case authorizes these optional extensions. MCP guidance is nested under Agents SDK, not a standalone skill. |
| `cloudflare-one`, `cloudflare-one-migrations`, `gateway-workers` | Deferred                     | Relevant to future Access/Tunnel/networking work, but those integrations and their owning network controls are intentionally not configured.                                                                    |
| `turnstile-spin`                                                 | Rejected for this foundation | It includes helper scripts for account/API operations and persistence. Those scripts are outside scope and were not inspected/executed; no need to vendor an account-operating workflow.                        |
| `cloudflare-email-service`                                       | Rejected for this foundation | Email service is unrelated to the gateway's current local surface.                                                                                                                                              |

The top-level inventory also included `sandbox-next`, `sandbox-stable`,
`sandbox-migrate-to-next`, and `k2`; they were deferred as unrelated to this
Worker scaffold. No ratings or product-specific popularity statistics were
fabricated. No community collection was added: the official collection covers
the immediate Worker/Wrangler need, and no maintained gap was established.

## Update and activation policy

`.agents/skills/` is the only canonical skill path. `npm run skills:check` is
offline. The explicit `npm run skills:update:stage -- <full-commit-sha>` command
downloads selected skill directories plus the license to ignored
`.skills-review/<sha>/` and prints diffs; it never replaces or activates the
checked-in skill files. Review all downloaded content before separately
adopting it and updating the lock/hashes.
