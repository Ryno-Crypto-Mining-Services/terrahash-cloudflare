---
applyTo: "scripts/**/*.mjs"
---

Keep scripts local-only unless the user explicitly authorizes an external
operation. Avoid shell interpolation of untrusted data; use fixed executable
paths and validated arguments. Deployment checks must fail closed, keep tokens
out of logs, and verify environment protection before Cloudflare credentials
are introduced. Validators must work offline.
