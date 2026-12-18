# terrahash-cloudflare

Cloudflare edge application scaffold and inert deployment definitions for
TerraHash Autopilot. This repository is an implementation foundation, not a
production-ready edge platform.

## Ownership and scope

This repository owns the thin Cloudflare Worker boundary, approved static
publication, Wrangler configuration, local testing, and Cloudflare-specific
operations. Autopilot orchestration, MCP execution, canonical identity and
contracts, and durable application state remain with their existing owners;
those sibling repositories were not accessible during discovery. Host and
cluster infrastructure remains outside this repository.

`apps/edge-gateway` implements `GET /healthz` and a harmless `GET /demo.json`
example, plus an optional allowlisted Autopilot origin proxy when configured.
Paid MCP `tools/call` on `POST /v1/paid/mcp/btc-insights` is Exact **$0.005**
(5000 atomic USDC) per call — no session token. See
[`docs/x402-gateway.md`](docs/x402-gateway.md).

`apps/x402-gateway` replaces the legacy `terrahash-x402-worker-production`
Worker. Default mode is a health stub (`X402_SETTLE_MODE=stub`). Interim
**Coinbase CDP Path B** can arm `GET /v1/paid/ping` (no Bazaar listing metadata)
when secrets are set; settle stays default-off. Proposed product
`GET /v1/paid/insights/network-overview` is fail-closed. Billable MG Path A
settle stays founder-gated. See [`docs/x402-gateway.md`](docs/x402-gateway.md),
[`docs/x402-bazaar-discovery.md`](docs/x402-bazaar-discovery.md), and
[`docs/runbooks/x402-opt-in-verification.md`](docs/runbooks/x402-opt-in-verification.md).

## Local quickstart

Prerequisites: Node.js `22.23.4` and npm. No Cloudflare account or credentials
are needed for local development.

```sh
npm ci
npm run dev
```

The local Worker is available at Wrangler's printed local URL. Try
`/healthz` and `/demo.json`; private or unconfigured routes return 404. To stop
the server, press Ctrl-C.

## Checks

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
npm run validate:config
npm run validate:workflows
npm run validate:copilot
npm run skills:check
npm run check
```

The test and build commands use local Workers tooling and do not deploy. The
build is a Wrangler dry run; it does not validate Cloudflare account access or
remote behavior.

## Configuration and operations

See [SPEC.md](SPEC.md), [docs/architecture.md](docs/architecture.md),
[docs/service-catalog.md](docs/service-catalog.md), and the [runbooks](docs/runbooks/).
Local `.dev.vars` files are ignored. Never place secrets in source, Wrangler
configuration, examples, or logs.

Deployment workflow definitions are present but fail closed until the
repository variable `CLOUDFLARE_DEPLOYMENTS_ENABLED` is explicitly configured
and staging/production environments are pre-created with a restricted
deployment branch policy (protected branches **or** Selected branches/tags
that allow the default branch — not "No restriction"). Environment Required
reviewers are not required by preflight (unavailable on Free orgs). Push to
`main` and `workflow_dispatch` both target production for the live public-edge
Worker (`terrahash-edge-gateway-public-staging`) when the gate is open. Merely
referencing a GitHub environment does not configure those protections. No
account or repository settings were changed by this repository alone.
See [GitHub setup](docs/github-setup.md) and the [deployment runbook](docs/runbooks/deployment.md).

## Copilot and vendored skills

Start with [AGENTS.md](AGENTS.md), then load the relevant checked-in skills in
`.agents/skills/`. Repository instructions, path-specific instructions, and
reusable prompts live under `.github/`. Skill provenance and review limits are
recorded in `third-party/skills.lock.json` and
`third-party/skills-evaluation.md`. Client discovery varies; see
[docs/agent-setup.md](docs/agent-setup.md).

The `cloudflare` and `cloudflare-one` skills are synced from the locally
installed skill library by `npm run skills:sync` and refreshed on a nightly
schedule. The sync resolves the upstream commit by content match, fails closed
when the payload cannot be verified, and never executes downloaded content or
performs a Cloudflare account operation. See the
[skill sync runbook](docs/runbooks/skill-sync.md).

## Status

The scaffold is local-only and operationally read-only. Sibling ownership,
backend contracts, identity propagation, discovery publication, and live
Cloudflare deployment prerequisites remain unverified or proposed; see
`docs/discovery.md`.

## Architecture

The diagram below shows the Workers in this repo and the services they call. Dashed edges depend on configuration. Note: per Elvis's decision on 2026-12-17 (10:22 PM MT), `apps/x402-discovery` is authoritative over the standalone `terrahash-x402-discovery` repo.

```mermaid
flowchart LR
  user["Clients / agents"]

  subgraph cfrepo["terrahash-cloudflare apps"]
    edge["edge-gateway<br/>GET /healthz, GET /demo.json<br/>optional origin proxy"]
    x402["x402-gateway<br/>GET /healthz<br/>CDP Path B routes<br/>paid routes /v1/paid/*"]
    proxy["registry-gateway-proxy<br/>allowlist: /registry/ prefix,<br/>GET HEAD POST DELETE"]
    disc["x402-discovery<br/>static discovery, GET/HEAD only"]
    site["rynocrypto-site<br/>static site + /beta handler"]
  end

  origin["Autopilot origin"]
  assets["Static assets (ASSETS)"]
  ledger[("SESSION_LEDGER<br/>Durable Object")]
  cdp["Coinbase CDP facilitator"]
  kc["Keycloak (IdP)"]
  registry["Registry gateway (MCP)"]
  entitle["Entitlement intake"]

  user --> edge
  user --> x402
  user --> disc
  user --> site
  edge -->|"/demo.json"| assets
  edge -.->|"allowlisted proxy paths, when configured"| origin
  site --> assets
  x402 -.->|"when settle armed"| ledger
  x402 -.->|"X402_SETTLE_MODE=cdp"| cdp
  x402 -.->|"client credentials"| kc
  x402 -.->|"paid forward, direct or via service binding"| registry
  x402 -.->|"service binding when settle armed"| proxy
  proxy --> registry
  x402 -.->|"settle reports, when configured"| entitle
```

Component table, labels and provenance: [docs/architecture.md](docs/architecture.md).
