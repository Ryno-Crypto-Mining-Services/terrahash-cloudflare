---
applyTo: "apps/*/src/**/*.ts"
---

Keep Workers default-deny. For `edge-gateway`, preserve worker-first routing and
explicitly allowlist any public asset path. Origin proxy is allowed only for
configured `ORIGIN_PROXY_PATHS` after stripping client identity headers and
attaching `X-Autopilot-Origin-Auth` (see `docs/origin-proxy.md`). For
`x402-gateway`, keep settle default-off (`X402_SETTLE_MODE=stub`); CDP Path B
may arm only with secrets (`docs/x402-gateway.md`). No origin proxy, no
homemade facilitator, no CORS, no open-proxy arbitrary URLs. Do not trust
caller-supplied tenant/auth headers. Generate server-side request IDs. Use the
installed Wrangler/runtime configuration and relevant `.agents/skills/`; add
runtime tests for behavior.
