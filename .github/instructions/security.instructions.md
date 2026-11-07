---
applyTo: "apps/edge-gateway/wrangler.json"
---

Keep credentials out of source, arguments, logs, examples, and client-visible
configuration. Never log request bodies, tokens, cookies, customer data, or
untrusted identity/correlation headers. Missing configuration must not enable
features. Validate all external values and avoid arbitrary outbound URLs. Do
not add secrets or account identifiers to committed files.
