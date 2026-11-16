---
applyTo: "apps/*/src/**/*.ts"
---

Keep Workers default-deny. For `edge-gateway`, preserve worker-first routing and
explicitly allowlist any public asset path. Origin proxy is allowed only for
configured `ORIGIN_PROXY_PATHS` after stripping client identity headers and
attaching `X-Autopilot-Origin-Auth` (see `docs/origin-proxy.md`). For
`x402-gateway`, keep the MG Path A health stub only — no origin proxy, no
facilitator, no payment routes (`docs/x402-gateway.md`). Do not trust
caller-supplied tenant/auth headers, add permissive CORS, or open-proxy
arbitrary URLs. Generate server-side request IDs. Use the installed
Wrangler/runtime configuration and relevant `.agents/skills/`; add runtime
tests for behavior.
