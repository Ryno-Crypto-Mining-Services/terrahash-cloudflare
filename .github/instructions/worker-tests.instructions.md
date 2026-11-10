---
applyTo: "apps/edge-gateway/test/**/*.ts"
---

Test behavior in the Cloudflare Workers runtime with the pinned Vitest
integration. Cover allowed methods, server-generated request IDs, exact asset
routes, unsupported methods, unknown paths, header stripping, default-deny
when `ORIGIN_BASE_URL` is empty, and authenticated allowlisted proxy when
configured. Keep ordinary tests credential-free and local.
