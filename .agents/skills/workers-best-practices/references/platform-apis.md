# Workers Platform API Checks

Use installed/generated types to check affected handlers and bindings. Consult
current Cloudflare docs when API or runtime compatibility is uncertain.

## Type validation

### Binding interface

Every binding needs a specific type. Prefer Wrangler-generated binding types
when bindings are present; do not add `any`, `unknown`, `object`, or broad
records for a binding.

### Handler and class signatures

Verify signatures against target runtime types:

- Confirm import paths for platform classes.
- Use `ExecutionContext` as the third module-handler argument if
  `ctx.waitUntil()` is needed.
- Ensure `fetch()` handlers return `Promise<Response>`.

### Binding access

- Module handlers access bindings through `env.X`.
- Platform base classes access bindings through `this.env.X`.

### Class patterns

Use the documented platform base class with `extends`, not `implements`, when
platform runtime behavior is required. Verify import paths, generics, renamed
properties, and constructor signatures against installed types.

## Serialization boundaries

Structured clone support does not imply JSON compatibility or SQL parameter
support. Check each API's encoding and compatibility date:

| Boundary | Check |
|---|---|
| Queue messages | Match `contentType`: JSON-compatible values, text strings, bytes as `ArrayBuffer`, or documented V8 structured-clone values. |
| Workflow step results | Verify serialization against the documented Workflow API and project types. |
| Durable Object KV storage | Follow the storage API's structured-clone contract. |
| Durable Object SQL | Bind supported SQL values and encode objects for the intended column representation. |
| WebSocket messages | Send a string, `ArrayBuffer`, or `ArrayBufferView`; explicitly encode objects. |

No queue, Workflow, Durable Object, or WebSocket integration is enabled here.
