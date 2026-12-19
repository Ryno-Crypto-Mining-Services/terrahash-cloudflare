import {
  GTM_CONNECT_HOSTS,
  GTM_IMG_HOSTS,
  GTM_INLINE_SCRIPT_SHA256,
  GTM_SCRIPT_HOSTS,
} from "./tracking.mjs";

// This module deliberately has NO production-enabled mode. Real persistence,
// approved distributed abuse enforcement and verified Turnstile are prerequisites
// for a separately reviewed implementation, not flags that unlock this stub.
export const MAX_BODY_BYTES = 8192;
export const PAGE_CSP =
  "default-src 'self'; " +
  `script-src 'self' https://challenges.cloudflare.com ${GTM_SCRIPT_HOSTS} ${GTM_INLINE_SCRIPT_SHA256}; ` +
  "style-src 'self'; " +
  `img-src 'self' data: ${GTM_IMG_HOSTS}; ` +
  "media-src 'self' blob:; font-src 'self'; " +
  `connect-src 'self' ${GTM_CONNECT_HOSTS}; ` +
  "frame-src https://challenges.cloudflare.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const limits = Object.freeze({
  email: 254,
  phone: 50,
  company: 200,
  operation: 2000,
  website: 200,
  "cf-turnstile-response": 2048,
});
const loopbacks = new Set(["localhost", "127.0.0.1", "[::1]"]);
const enabled = (url, env) =>
  env.BETA_DEV_STUB === "true" && loopbacks.has(url.hostname);
function json(data, status = 200, extra = {}) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      "Cross-Origin-Resource-Policy": "same-origin",
      ...extra,
    },
  });
}
function failure(status, message, extra) {
  return json({ ok: false, message }, status, extra);
}
class InputError extends Error {
  constructor(status) {
    super("Invalid request");
    this.status = status;
  }
}

// Development only: fixed-window counters are isolate-local, NOT global or
// production abuse protection. Retains only bounded ephemeral IP counters (no
// submission data). At capacity fail closed rather than evicting active limits.
export function createDevLimiter({
  clock = Date.now,
  maxEntries = 1024,
  limit = 5,
  windowMs = 60_000,
} = {}) {
  const counters = new Map();
  return {
    allow(ip) {
      const now = clock();
      for (const [key, value] of counters)
        if (now >= value.expires) counters.delete(key);
      const key = typeof ip === "string" && ip.length <= 64 ? ip : "unknown";
      const entry = counters.get(key);
      if (entry) {
        if (entry.count >= limit) return false;
        entry.count += 1;
        return true;
      }
      if (counters.size >= maxEntries) return false;
      counters.set(key, { count: 1, expires: now + windowMs });
      return true;
    },
  };
}

async function readBounded(body, maxBytes = MAX_BODY_BYTES, timeoutMs = 5000) {
  if (!body) throw new InputError(400);
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new InputError(408)), timeoutMs);
  });
  try {
    while (true) {
      const { done, value } = await Promise.race([reader.read(), timeout]);
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new InputError(413);
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } catch (error) {
    // Do not wait for a hostile source's cancellation promise.
    void reader.cancel().catch(() => {});
    throw error instanceof InputError ? error : new InputError(400);
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}

async function parseSubmission(request) {
  const length = request.headers.get("content-length");
  if (length !== null) {
    if (!/^\d+$/.test(length)) throw new InputError(400);
    if (Number(length) > MAX_BODY_BYTES) throw new InputError(413);
  }
  if (request.headers.has("content-encoding")) throw new InputError(415);
  const type = (request.headers.get("content-type") || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (!["application/json", "application/x-www-form-urlencoded"].includes(type))
    throw new InputError(415);
  const text = await readBounded(request.body);
  let data;
  if (type === "application/json") {
    try {
      data = JSON.parse(text);
    } catch {
      throw new InputError(400);
    }
  } else {
    data = Object.create(null);
    // URLSearchParams otherwise silently repairs invalid escapes/UTF-8.
    try {
      decodeURIComponent(text.replace(/\+/g, " "));
    } catch {
      throw new InputError(400);
    }
    for (const [key, value] of new URLSearchParams(text)) {
      if (Object.hasOwn(data, key)) throw new InputError(400);
      data[key] = value;
    }
  }
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw new InputError(400);
  for (const [key, value] of Object.entries(data)) {
    if (
      !Object.hasOwn(limits, key) ||
      typeof value !== "string" ||
      value.length > limits[key] ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
    )
      throw new InputError(400);
  }
  if (
    typeof data.email !== "string" ||
    !/^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(
      data.email,
    )
  )
    throw new InputError(400);
  const [local, domain] = data.email.split("@");
  if (
    local.length > 64 ||
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..") ||
    domain.split(".").some((label) => label.length > 63)
  )
    throw new InputError(400);
  if (
    (data.website || "").trim() ||
    typeof data["cf-turnstile-response"] !== "string" ||
    !data["cf-turnstile-response"].trim()
  )
    throw new InputError(400);
  return data;
}

// Exported for fixture testing and future separately approved integration. No
// request path calls this helper today: the local stub cannot send live tokens.
export async function verifyTurnstile({
  secret,
  token,
  hostname,
  action,
  fetchImpl = fetch,
  timeoutMs = 3000,
} = {}) {
  if (
    typeof secret !== "string" ||
    !secret ||
    typeof token !== "string" ||
    !token.trim() ||
    token.length > 2048 ||
    !hostname ||
    !action
  )
    return false;
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(false);
    }, timeoutMs);
  });
  const verification = (async () => {
    try {
      const response = await fetchImpl(
        "https://challenges.cloudflare.com/turnstile/v0/siteverify",
        {
          method: "POST",
          body: new URLSearchParams({ secret, response: token }),
          signal: controller.signal,
        },
      );
      if (!response.ok) return false;
      const result = JSON.parse(
        await readBounded(response.body, MAX_BODY_BYTES, timeoutMs),
      );
      return (
        result?.success === true &&
        result.hostname === hostname &&
        result.action === action
      );
    } catch {
      return false;
    }
  })();
  try {
    return await Promise.race([verification, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Inject verification and time/limiter in tests. The default dev verifier checks
// presence/shape only in parseSubmission; it is NOT a genuine Turnstile check.
// This intentional non-network validation stub can never enable production.
export function createBetaHandler({
  limiter = createDevLimiter(),
  verify = async () => true,
} = {}) {
  return async function handleBeta(request, env = {}) {
    const url = new URL(request.url);
    if (!["/beta/submit", "/beta/config"].includes(url.pathname)) return null;
    const config = url.pathname === "/beta/config";
    const method = config ? "GET" : "POST";
    if (request.method !== method)
      return failure(405, "Method not allowed.", { Allow: method });
    const dev = enabled(url, env);
    if (config)
      return json({ enabled: dev, development: dev, persistent: false });
    // Always disabled before reading any submission or invoking any integration.
    if (!dev)
      return failure(
        503,
        "Applications are not open here yet. Nothing was saved.",
      );
    const host = request.headers.get("host");
    const site = request.headers.get("sec-fetch-site");
    if (
      request.headers.get("origin") !== url.origin ||
      (host !== null && host !== url.host) ||
      (site !== null && site !== "same-origin")
    )
      return failure(403, "Same-origin submission required.");
    if (!limiter.allow(request.headers.get("cf-connecting-ip")))
      return failure(429, "Too many attempts. Please try again later.", {
        "Retry-After": "60",
      });
    try {
      const data = await parseSubmission(request);
      if (
        !(await verify({
          token: data["cf-turnstile-response"],
          hostname: url.hostname,
          action: "beta",
        }))
      )
        return failure(400, "Verification failed. Nothing was saved.");
      return json({
        ok: true,
        persistent: false,
        message: "Development validation only. Nothing was stored or sent.",
      });
    } catch (error) {
      return failure(
        error instanceof InputError ? error.status : 400,
        "Unable to validate submission. Nothing was saved.",
      );
    }
  };
}
