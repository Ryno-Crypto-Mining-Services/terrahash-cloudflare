---
applyTo: "apps/edge-gateway/test/**/*.ts"
---

Test behavior in the Cloudflare Workers runtime with the pinned Vitest
integration. Cover allowed methods, server-generated request IDs, exact asset
routes, unsupported methods, unknown paths, headers, and absence of backend or
outbound functionality. Keep ordinary tests credential-free and local.
