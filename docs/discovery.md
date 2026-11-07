# Discovery record

Date: 2026-11-07. Findings below distinguish observed repository evidence from
the proposed architecture in the task statement.

## Intended repository and local state

- Working directory: `/home/runner/work/terrahash-cloudflare/terrahash-cloudflare`.
- Remote: `origin` points to the task's
  `Ryno-Crypto-Mining-Services/terrahash-cloudflare` repository.
- GitHub repository metadata reports default branch `main`.
- Default-branch base SHA: `70dbff18f23e9c5409015939436c50489a12a13e`.
- Task-branch head at discovery: `b72cdca8c6832fd639ddf54cf4ede36db23762fe`.
- The local clone contains only the task branch; `refs/remotes/origin/HEAD` is
  not set. Its base commit contains only `README.md`; there were no preexisting
  tests, toolchain, workflow, manifests, `AGENTS.md`, SPEC, plan, ADRs, policies,
  protocol lock, contracts, or deployment configuration.
- Initial README evidence: the repository is for Cloudflare services config
  and deployment files supporting TerraHash Autopilot.
- No local changes existed at discovery.

## Requested sibling evidence

Current GitHub content/search requests for each requested sibling repository
returned 404 or did not list the repository. This does not establish whether it
is private, renamed, or unavailable; no sibling commit SHA or file path could
be verified.

| Repository                                            | Evidence attempted                                      | Result                                                                                                                                 |
| ----------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `Ryno-Crypto-Mining-Services/terrahash-autopilot`     | Current organization/repository search and root content | Inaccessible (404); no README, AGENTS, SPEC, DEVELOPMENT_PLAN, ADR, contract, policy, protocol lock, or deployment manifest inspected. |
| `Ryno-Crypto-Mining-Services/btc-insights-mcp-server` | Current organization/repository search and root content | Inaccessible (404); same unavailable evidence.                                                                                         |
| `Ryno-Crypto-Mining-Services/terrahash-ansible`       | Current organization/repository search and root content | Inaccessible (404); same unavailable evidence.                                                                                         |

Consequently, ownership/interface details in `docs/architecture.md` are
proposals derived from the task statement, not verified or accepted sibling
architecture. Protocol versions, schema ownership, identity, origin, retry,
idempotency, streaming, and deployment prerequisites remain unknown.

## Cloudflare skill source

- Official source: https://github.com/cloudflare/skills
- Default branch and reviewed full commit: `main`,
  `6eb6c781aa9b6438e0c7307bd102788a75fe1a6d` (2026-11-06).
- The repository lists actual skills such as `workers-development`,
  `cloudflare-app-bootstrap`, `wrangler`, `workers-best-practices`,
  `workers-profiling`, `cf-cli`, `frameworks-on-cloudflare`, `cloudflare-one`,
  `gateway-workers`, `durable-objects`, and `agents-sdk`. Product notes for
  D1/KV/R2/Queues/Workflows/AI Gateway and MCP can be nested references rather
  than separately named skills.
- The source declares Apache-2.0. Installed skills and license text are recorded
  in `third-party/skills.lock.json` and `third-party/notices/`.
- The upstream README/repository metadata provided a popularity snapshot
  (about 3.3k stars and 343 forks) and a recent main commit on 2026-11-06.
  Popularity and recent activity are not a per-skill security guarantee.

## Official documentation checked

- Cloudflare static assets and routing:
  https://developers.cloudflare.com/workers/static-assets/
  and https://developers.cloudflare.com/workers/static-assets/binding/.
- Wrangler config, compatibility dates, and environment behavior:
  https://developers.cloudflare.com/workers/wrangler/configuration/,
  https://developers.cloudflare.com/workers/wrangler/environments/, and
  https://developers.cloudflare.com/workers/configuration/compatibility-dates/.
- Workers Vitest testing and version migration:
  https://developers.cloudflare.com/workers/testing/vitest-integration/ and
  https://developers.cloudflare.com/workers/testing/vitest-integration/migration-guides/migrate-to-vitest-plugin/.
  Registry metadata confirmed `@cloudflare/vitest-plugin@1.6.0` accepts
  Vitest `^4.1.0 || ^5.0.0`; this foundation pins Vitest 4.1.0.
- GitHub agent skills:
  https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-cloud-agent/add-skills.
- GitHub Copilot customization formats and compatibility:
  https://docs.github.com/en/copilot/reference/customization-cheat-sheet and
  https://docs.github.com/en/copilot/reference/custom-agents-configuration.
- GitHub environment and protection APIs:
  https://docs.github.com/en/rest/deployments/environments and
  https://docs.github.com/en/rest/deployments/branch-policies.
- Cloudflare documentation direct retrieval was unavailable in this session;
  official search results and npm package metadata were used. This is not a
  substitute for testing the configuration against a live account.

## Assumptions and limits

- `main` is the current default branch as reported by GitHub repository
  metadata; that branch was not present locally for direct inspection.
- The thin-edge ownership boundaries requested in the task are treated as
  proposals until owners confirm them.
- No Cloudflare, GitHub repository, or sibling settings/resources were changed.
- The only Actions run visible during discovery was the active Copilot task run;
  its failed-jobs query returned no failures. The live job-log request returned
  HTTP 404 while the run was in progress. This is not evidence of a CI failure.
- No account-side environment protections, plan features, token scopes,
  credentials, deployment history, or rollback versions were inspected.
