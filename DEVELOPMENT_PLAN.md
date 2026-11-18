# Development plan

Each phase depends on explicit ownership and approval. A completed local phase
does not imply live integration or production readiness.

1. **Local scaffold, Copilot, reviewed skills, and CI** — Owner: this repository.
   Deliver the default-deny Worker, documented local checks, reviewed skill
   bundle, Copilot guidance, and non-deploying checks. Validate with `npm run
check` and review; no Cloudflare account is required. This repository
   foundation is the only implemented phase.
2. **Verify origin and identity contract** — Owners: this repository and
   Autopilot. **Partial (S4):** allowlisted origin proxy + shared-secret origin
   auth headers documented in `docs/origin-proxy.md`; Autopilot nexus rejects
   unauthenticated non-loopback. **Partial (S6):** allowlisted paid-path mode
   - MG rule docs (`docs/monetization-gateway.md`); live MG settle still blocked
     on closed beta / wallet. **Partial (S7):** controlled public-origin runbooks
     (`docs/controlled-public-origin.md`) + `public-staging` Wrangler env sketch
     (`workers_dev=false`, empty `ORIGIN_BASE_URL`, `EDGE_PRINCIPAL_ID=public-edge`);
     public DNS / MG beta remain founder ops. Remaining: IdP JWT tenant claims,
     streaming/idempotency SLOs, founder live settle acceptance.
   - **Payment channels (planning):** founder Phase B primary remains Cloudflare
     **x402** / Monetization Gateway (Agentic Payments Path A). Do **not** adopt
     Worker CDP Path B as Autopilot origin MG `PAYMENT-CONTEXT` substitute —
     interim Path B on `terrahash-x402.*` is allowed (default-off) while MG is
     closed beta; it does not mint MG JWTs for nexus entitlement. Local Path B
     now includes Bazaar discovery metadata on the diagnostic ping; indexing and
     retail Coinbase MCP curated-catalog admission remain separate external
     milestones (see `docs/x402-bazaar-discovery.md`,
     `docs/x402-retail-coinbase-mcp-admission.md`).
     **MPP** is a **named** peer payment channel (not omitted from inventory):
     payment-method-specific settle (e.g. `tempo.charge`), one-way MPP→x402
     client compatibility; live `mppx` / mpp-proxy accept stays founder-gated
     and is **not** Phase B primary. Agents SDK `paidTool` (Path C) stays
     deferred. Autopilot may admit **Stripe** and Google **AP2** client payment
     proofs into the same entitlement model. This Worker must **not** implement
     a homemade facilitator; live routes stay off until founder approval. See
     `docs/monetization-gateway.md`.
   - **ANP:** not an edge MVP deliverable. Optional post-MVP static discovery only
     if Autopilot protocol owner approves; ANP is not wire-compatible with pinned
     MCP/A2A and has no x402 (Autopilot `docs/research/anp-implementation-review.md`).
3. **Validate discovery publication** — Owners: this repository and canonical
   protocol owner, to be identified. Requires pinned protocol/schema revisions,
   validated metadata, capability review, approved public fields, and contract
   tests. No metadata is currently published. Founder discovery targets remain
   MCP / A2A / x402 metadata — **not** ANP Agent Description publication.
4. **Approve GitHub/Cloudflare setup and staging integration** — Owners:
   repository maintainers and Elvis. Requires verified default branch, review
   ownership, environment protection, plan availability, scoped API token,
   configured Worker/account/URL, cost review, and explicit activation approval.
   Runbook gates and local validators exist; no settings or resources were
   changed and deployment has not been tested.
5. **Beta/production hardening** — Owners: application/security/operations
   owners to be identified. Requires threat model, accepted contracts, privacy
   and retention review, observability and alerting decisions, load/failure
   tests, incident and rollback exercises, and explicit operational approval.
   No production-readiness claim is made.
