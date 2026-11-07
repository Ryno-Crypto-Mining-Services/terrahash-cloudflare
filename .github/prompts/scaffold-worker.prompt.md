# Add a safe Worker endpoint

First read `AGENTS.md`, `SPEC.md`, the Worker instructions, and the relevant
`.agents/skills/` files. Inspect the current Worker and tests before editing.

Scope: implement only the requested endpoint in `apps/edge-gateway`, add focused
Workers runtime tests, and update directly related docs/config. Preserve
server-generated correlation IDs, no-store/safe response headers, default-deny
unknown routes, and Worker-first static asset isolation.

Do not add a proxy, auth/tenant mechanism, permissive CORS, payments, database,
Cloudflare resource binding, live integration, or deployment. Do not assume a
contract; identify its canonical owner and version or document it as unresolved.

Acceptance: method/status behavior and relevant security cases are tested;
local setup needs no account; `npm run check` passes. Report skipped checks,
assumptions, changed paths, and side effects. Ask for explicit approval before
any cloud operation or repository setting change.
