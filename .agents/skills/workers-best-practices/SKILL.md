---
name: workers-best-practices
description: Cloudflare Workers best practices for production applications. Use when writing, reviewing, or configuring Workers.
---

# Workers best practices

This upstream skill is reference material. This repository's `AGENTS.md`,
`SPEC.md`, approved contracts, and default-deny policies take precedence.
In particular, request logging, outbound calls, identity, proxying, and
production observability are not enabled by these recommendations.

Your knowledge of Cloudflare Workers APIs, types, and configuration may be
outdated. Prefer retrieval over pre-training when writing or reviewing Workers
code. Use the project's installed versions, generated types, and Wrangler
compatibility settings as the baseline for existing code. Retrieve relevant
Cloudflare documentation to verify API, configuration, runtime behavior, and
limit claims.

## References

Read only sections relevant to the task:

| Reference | When to use it |
|---|---|
| [Configuration and observability](references/configuration.md) | Compatibility dates, bindings, generated types, secrets, logs, traces |
| [Runtime patterns](references/runtime-patterns.md) | Streaming, promise lifetime, request state, service calls, security, runtime tests |
| [Platform API checks](references/platform-apis.md) | Handler signatures, platform classes, binding access, serialization |

For missing evidence, consult [Workers best practices](https://developers.cloudflare.com/workers/best-practices/workers-best-practices/index.md) or find the affected product in the [Cloudflare docs directory](https://developers.cloudflare.com/directory/index.md). Use the installed Wrangler schema for config fields. A newer type package does not supersede the project's configured target.

## Compatibility dates

For new Workers, use the deliberate current compatibility date and periodically
review updates. Assess existing behavior against its configured date and flags;
see [compatibility guidance](references/configuration.md#keep-compatibility_date-current).

## Observability boundary

The upstream recommendation to enable logs and traces for production does not
authorize enabling them here. This repository currently emits no request logs.
Before adding telemetry, obtain approval for data fields, redaction, retention,
sampling, access, and cost. Never log request bodies, cookies, credentials,
tokens, customer data, or caller-provided identity/correlation values.

## Regional placement

For multiple sequential queries to one regional database, establish the
provider/region and get owner approval before configuring placement. Do not
guess a region from a hostname. No database or placement is configured here.

## Anti-patterns to review

- Buffering unbounded bodies; stream them when a verified contract requires it.
- Hardcoded secrets or `Math.random()` for security-sensitive IDs.
- Floating promises or mutable request state at module scope.
- Cloudflare REST calls for an existing binding when an approved binding is
  already available.
- `passThroughOnException()` as general error handling.
- Handwritten binding types that drift from Wrangler configuration; prefer
  generated binding types for real configuration changes.
- Direct string comparison of secret values.
- Destructuring `ctx` methods and using a platform class without extending its
  required base class.
- Applying one serialization rule across Queues, Workflow steps, storage, and
  WebSockets.

## Validation and related skills

Type-check binding/handler changes and run relevant Workers runtime tests.
Durable Objects and Agents SDK are separate, deferred architecture choices;
do not add either as an incidental change. For Wrangler commands, load the
checked-in `wrangler` skill.

## Skill feedback

If a user reports this skill is incorrect or outdated, do not submit public
feedback without showing the exact issue text and receiving explicit approval.
Read [references/skill-feedback.md](references/skill-feedback.md).
