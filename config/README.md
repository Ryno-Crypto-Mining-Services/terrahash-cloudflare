# Configuration boundary

Worker-specific configuration belongs in each app's `wrangler.json`
(`apps/edge-gateway`, `apps/x402-gateway`).
Its staging/production names and account IDs are conspicuous placeholders;
there are no active routes, domains, or service bindings.

`environments.example.json` lists names only and is not consumed by Wrangler.
Do not add account secrets or duplicate resource ownership here. Cloudflare
account/zone infrastructure ownership and any existing IaC remain unverified;
see `infra/README.md`.
