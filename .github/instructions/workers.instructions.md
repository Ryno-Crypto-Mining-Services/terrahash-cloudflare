---
applyTo: "apps/edge-gateway/src/**/*.ts"
---

Keep the Worker default-deny. Preserve worker-first routing and explicitly
allowlist any public asset path. Do not add proxying, outbound requests,
identity/tenant authority, permissive CORS, or private routes without an
approved canonical contract and security tests. Generate server-side request
IDs; do not trust caller-supplied values. Use the installed Wrangler/runtime
configuration and relevant `.agents/skills/`; add runtime tests for behavior.
