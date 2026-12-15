# Cloudflare zone desired-state (file-only)

This folder holds **desired** zone configuration that must not be applied by
CI, `npm run check`, or an unattended agent. Elvis / DevOps apply after
explicit approval.

| File                      | Purpose                                                                                                  | Applied?                              |
| ------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `x402-root-redirect.json` | Single Redirect: `GET`/`HEAD` `https://x402.rynocrypto.com/` → `https://discovery.rynocrypto.com/` (302) | **No** — PR ships file + runbook only |

See [`docs/runbooks/x402-discovery-redirect.md`](../../docs/runbooks/x402-discovery-redirect.md).
