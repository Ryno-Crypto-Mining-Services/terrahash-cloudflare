# Workers Runtime Patterns

Consult sections relevant to affected behavior. Retrieve current documentation
when API behavior, compatibility, or limits are uncertain. Examples below are
generic references, not authorization for this repository to add downstream
calls, logs, state, or services.

## Request and response handling

### Stream request and response bodies

Workers have memory limits. Buffering unbounded bodies may exhaust memory.
Stream large data through a `TransformStream` or pass `response.body` directly.
Buffer only known-small inputs/outputs such as this repository's static demo
JSON.

### Use `waitUntil` for post-response work

`ctx.waitUntil()` can extend a request's lifetime for approved background work.
Do not destructure context methods; that can lose the receiver. This repository
currently starts no background work.

## Architecture

### Use bindings for Cloudflare services

For approved Cloudflare resources, bindings are direct in-process references.
Do not add REST calls for resources that have approved bindings. This repository
has no storage, queue, workflow, database, or outbound service binding.

### Queues, Workflows, service bindings, and databases

These are separate architecture choices with delivery, state, trust, and
ownership consequences. Do not add them here without an accepted contract and
owner approval. Existing Autopilot orchestration and backend state are not to be
replaced by Worker services.

## Code patterns

### Request-scoped state

Workers reuse isolates. Do not store mutable per-request data in module scope;
pass state through request functions.

### Promise lifetime

Await or return promises that affect a response. Use `ctx.waitUntil()` only for
approved work that may continue after a response. Avoid floating promises.

### Platform limits

Consider CPU/memory constraints and retrieve current platform limits before
making performance claims. Do not add services to offload work unless
architecture approves them.

## Security

### Web Crypto

Use `crypto.randomUUID()` or `crypto.getRandomValues()` for random IDs. Do not
use `Math.random()` for security-sensitive values. Use constant-time comparison
for secret comparisons if a reviewed authentication design introduces them.

### Error behavior

`passThroughOnException()` can fail open to an origin. Keep the current
default-deny behavior; do not add origin forwarding as generic error handling.
Do not log exception/request details until a redacted telemetry design is
approved.

## Development and testing

Cloudflare's Workers Vitest integration executes tests in a Workers runtime.
Use the version already pinned in this repository and test changes locally
without credentials. No tests establish production or account-side behavior.

## Skill feedback

For incorrect or outdated skill guidance, require explicit approval before any
public issue. See [references/skill-feedback.md](skill-feedback.md).
