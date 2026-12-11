# Private-beta backend proposal

Status: no resources, bindings, secrets, Turnstile keys, email routes or live submission enabled. Decision required before persistence or deployment.

## Recommendation: D1 primary record, notification as a separate approved integration

D1 provides an auditable application table, explicit timestamps, retention/deletion queries, and a durable record before any success response. A successful insert is the only production success condition. Notifications are optional downstream work and must not turn a stored application into a reported failure that encourages duplicates. Use an idempotency key and bounded retry handling. Requires explicit D1 resource/binding approval; none created.

KV: easy bounded records and expiry, but eventual consistency, weak querying and no robust distributed increment for rate limits. Good for low-volume expiring records, weaker review/deletion workflow. Never use a read-increment-write KV counter as a global abuse guarantee.

Email: Cloudflare Email Routing alone is not an arbitrary transactional-email persistence backend. An approved send_email binding/destination or provider must be configured separately. Delivery failures and retention in mailboxes complicate deletion and reliable stored-before-success semantics. Do not report successful storage from a queued message unless that is the explicitly approved durable workflow.

Existing CRM: best if a real owner and workflow already exist; requires named provider, retention/deletion contract, secret management, failure semantics and cost approval. No CRM identified or probed.

## Validation-only local stub

Same existing Worker, POST /beta/submit, development-only mock flag plus loopback hostname. Validate before returning a clearly labelled non-persistent dev result. Default production branch returns 503 with an accessible 'Applications are not open here yet. Nothing was saved.' message, never success. No submission bodies in logs, query strings, console output or analytics. Use POST, including no-JS fallback.

Enforce same Origin + allowed host checks, same-site Fetch Metadata checks where supplied, strict content type, streaming body byte limit (also bound Content-Length), allowed-field schema, required bounded email, optional bounded phone/company, bounded operation notes, hidden honeypot, single submit in flight and request timeout. Map field errors accessibly and preserve user input only in the current page memory. Reject oversized input and unsupported methods. Local isolate token-bucket tests can prove the algorithm but not distributed production enforcement.

Production abuse enforcement requires an approved rate-limit binding or a separately approved distributed gateway policy; an isolate-local Map is not sufficient. Production remains disabled until persistence, durable rate limiting and Turnstile verification are configured. Explicit Turnstile challenge on the page, verify token server-side with expected hostname/action, bound verification timeout, reject missing/failed tokens, never log token. Dev can use a deterministic injected verifier in tests without calling Cloudflare. Do not create live keys.

## CSP and third-party policy conflict to resolve

User requests both 'no third-party scripts' and Cloudflare Turnstile. Turnstile's official widget necessarily loads a Cloudflare-hosted script/frame. Proposed narrow exception: challenges.cloudflare.com only for Turnstile, with self-only application JS and no analytics/tracking scripts. Do not silently treat Turnstile as same-origin or claim zero third-party requests when enabled. Default disabled production form needs no external widget. Exact CSP exceptions must be reviewed before activation.

## Privacy decisions

Collected: email (required), phone/company (optional), operation notes. Purpose: evaluating beta access only. Proposed retention: rejected/inactive applications deleted after 90 days; accepted applications transitioned only with separately explained terms. This is a proposal, not an approved policy. Deletion contact and intended notification recipient: contact@rynocrypto.com, supplied by the user. No mail route or delivery integration is configured. No live collection until retention and the backend are confirmed. Never retain raw IP addresses for application review; abuse counters need a separately approved bounded retention policy.

## Required tests before implementation is complete

Valid/invalid email; absent optional fields; length bounds; streamed size overflow; false Content-Length; honeypot; Origin missing/mismatch/null; Fetch Metadata cross-site; unsupported content type/method; Turnstile absent/rejected/wrong hostname/wrong action/timeout; rate bursts and expiry; non-loopback dev flag; production disabled response; storage failure; persisted-before-success; status/field announcement; no-JS POST; no PII logging. Implemented validation/abuse/Turnstile-fixture checks are exercised by npm test; see REPORT.md for observed counts. Storage-failure, persisted-before-success, distributed enforcement and live Turnstile integration remain gated and untested because no production integration is approved or implemented.
