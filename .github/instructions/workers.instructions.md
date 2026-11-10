---
applyTo: "apps/edge-gateway/src/**/*.ts"
---

Keep the Worker default-deny. Preserve worker-first routing and explicitly
allowlist any public asset path. Origin proxy is allowed only for configured
`ORIGIN_PROXY_PATHS` after stripping client identity headers and attaching
`X-Autopilot-Origin-Auth` (see `docs/origin-proxy.md`). Do not trust
caller-supplied tenant/auth headers, add permissive CORS, or open-proxy
arbitrary URLs. Generate server-side request IDs. Use the installed
Wrangler/runtime configuration and relevant `.agents/skills/`; add runtime
tests for behavior.
