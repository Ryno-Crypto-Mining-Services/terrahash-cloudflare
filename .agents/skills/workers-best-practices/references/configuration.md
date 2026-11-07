# Workers Configuration and Observability

Use the project's Wrangler configuration and installed
`node_modules/wrangler/config-schema.json` to check fields and binding
declarations. Consult current product docs when a field or compatibility
requirement needs verification. Doc paths below are relative to
`https://developers.cloudflare.com`.

> Repository boundary: keep request logs/traces disabled until data fields,
> redaction, retention, access, sampling, and cost are approved. Never log
> secrets, credentials, cookies, bodies, customer data, or untrusted identity.

## Configuration

### Keep compatibility_date current

Set `compatibility_date` to today on new projects. Encourage periodic updates
on existing projects to adopt new runtime behavior and fixes. Review the
intervening compatibility changes and run relevant tests when advancing the
date.

**Check**: `compatibility_date` exists and supports the affected feature with
the configured flags. Recommend updates as maintenance; flag a compatibility
defect when the configured date or flags do not support the required behavior.

```jsonc
{
  "compatibility_date": "$today",
  "compatibility_flags": ["nodejs_compat"]
}
```

**Retrieve**: current compatibility dates at
`/workers/configuration/compatibility-dates/`.

### Enable nodejs_compat

The `nodejs_compat` flag enables Node.js built-in modules (`node:crypto`,
`node:buffer`, `node:stream`). Many libraries require it. Missing this flag can
cause import errors at runtime.

**Check**: `compatibility_flags` includes `"nodejs_compat"` only when code
requires those modules.

### Generate binding types with wrangler types

For real binding changes, generate types from Wrangler configuration with
`wrangler types`; regenerate after adding or renaming bindings. This small
scaffold currently uses a local static asset fetcher and does not commit
generated declarations.

### Store secrets with Wrangler secrets

Secrets must never appear in Wrangler config or source. Use `wrangler secret`
for runtime secrets when an approved integration exists. Non-secret config
belongs in `vars`. Verify `.dev.vars` remains ignored.

### Use JSONC/JSON for config

Prefer `wrangler.jsonc`; JSONC supports config comments. Wrangler also accepts
`wrangler.json`. Newer features may be available only in JSON config.

## Binding-code consistency

For executable Worker examples, verify `name`, `compatibility_date`, and `main`
against the installed Wrangler schema.

1. Every binding reference in code has a corresponding configuration entry.
2. Binding names match exactly and are explicitly declared.
3. Durable Object class names and migrations match only where that feature is
   approved.

An unused binding alone is not a finding; establish a concrete consequence.

## Compute placement

For multiple sequential queries to a regional database, identify the actual
provider and region and configure a region hint only after approval. Preserve
explicit placement and ask rather than guessing. Local development does not
measure production placement.

## Observability

Generic Cloudflare production guidance recommends Workers Logs and Traces. This
repository intentionally does not configure them. Before enabling telemetry,
obtain approval for fields, redaction, retention, sampling, access, and cost;
never log request/customer/credential data.
