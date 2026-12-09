/**
 * Same-account REGISTRY_GATEWAY Fetcher target (TA-345 option 2).
 *
 * x402-gateway service-binds here for settle-armed registry MCP hops so
 * Keycloak public fetch and registry forward use distinct outbound pools.
 * Service bindings may rewrite the Request hostname to this Worker name —
 * rebuild https://ALLOWED_REGISTRY_HOST + path/query before upstream fetch.
 *
 * Service-binding target for staging/production (wrangler env name is the
 * ops pin). No Access/DNS/Tunnel changes. Persisted **console** logs may be
 * on for hop diagnosis (`observability.logs.enabled` + `persist`); keep
 * `invocation_logs=false` so CF does not store Payment-Context /
 * mcp-session-id request headers. Never log bodies, Authorization, or
 * credentials.
 *
 * AppSec #90: path prefix + method allowlist + header allowlist (default-deny).
 */

import type { ProxyEnv } from "./env";
import { allowedRegistryHost } from "./env";

/** MCP registry path pin — x402 only forwards under /registry/ (not bare /registry). */
const ALLOWED_PATH_PREFIX = "/registry/";

/** Methods used by RegistryGatewayForwarder + mcp-session prime/teardown. */
const ALLOWED_METHODS = new Set(["GET", "HEAD", "POST", "DELETE"]);

/**
 * Headers x402 authors on registry hops. Deny-by-default: Cookie,
 * cf-access-*, Host, and other identity/framing headers never forward.
 */
const ALLOWED_HEADERS = new Set([
  "authorization",
  "accept",
  "content-type",
  "content-encoding",
  "mcp-method",
  "mcp-session-id",
  "mcp-protocol-version",
  "x-request-id",
  "x-terrahash-payment-context",
  "a2a-version",
  "a2a-extensions",
]);

/** Match x402 stripCallerIdentityHeaders prefix families. */
const DENY_HEADER_PREFIXES = ["cf-", "x-forwarded-"] as const;

/**
 * Decode percent-encoding to a stable form, then resolve `.` / `..` so encoded
 * traversal like `/registry/..%2fapi` cannot pass a raw-prefix check.
 * Returns null when decoding fails, residual encoding remains, or `..`
 * escapes above root.
 */
export function canonicalizePath(pathname: string): string | null {
  let current = pathname;
  for (let i = 0; i < 8; i += 1) {
    try {
      const next = decodeURIComponent(current);
      if (next === current) {
        break;
      }
      current = next;
    } catch {
      return null;
    }
  }
  if (/%|\\/.test(current)) {
    return null;
  }

  const hadTrailingSlash = current.endsWith("/") && current !== "/";
  const segments = current.split("/");
  const out: string[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (i === 0 && seg === "") {
      continue;
    }
    if (seg === "" && i === segments.length - 1) {
      continue;
    }
    if (seg === "" || seg === ".") {
      continue;
    }
    if (seg === "..") {
      if (out.length === 0) {
        return null;
      }
      out.pop();
      continue;
    }
    out.push(seg);
  }

  if (out.length === 0) {
    return "/";
  }
  let result = `/${out.join("/")}`;
  if (hadTrailingSlash) {
    result += "/";
  }
  return result;
}

function pathAllowed(canonicalPath: string): boolean {
  return canonicalPath.startsWith(ALLOWED_PATH_PREFIX);
}

function rebuildAllowlistedUrl(
  request: Request,
  allowedHost: string,
  canonicalPath: string,
): URL {
  const incoming = new URL(request.url);
  const target = new URL(incoming.href);
  target.protocol = "https:";
  target.hostname = allowedHost;
  target.port = "";
  target.username = "";
  target.password = "";
  target.pathname = canonicalPath;
  return target;
}

function headerAllowed(name: string): boolean {
  const lower = name.toLowerCase();
  if (DENY_HEADER_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return false;
  }
  return ALLOWED_HEADERS.has(lower);
}

function forwardHeaders(request: Request): Headers {
  const headers = new Headers();
  for (const [name, value] of request.headers) {
    if (!headerAllowed(name)) {
      continue;
    }
    headers.set(name, value);
  }
  return headers;
}

export default {
  async fetch(request: Request, env: ProxyEnv): Promise<Response> {
    const allowedHost = allowedRegistryHost(env);
    if (
      !allowedHost ||
      allowedHost.includes("/") ||
      allowedHost.includes(":")
    ) {
      return new Response("Misconfigured", { status: 500 });
    }

    const method = request.method.toUpperCase();
    if (!ALLOWED_METHODS.has(method)) {
      return new Response("Method Not Allowed", { status: 405 });
    }

    const incoming = new URL(request.url);
    const canonicalPath = canonicalizePath(incoming.pathname);
    if (!canonicalPath || !pathAllowed(canonicalPath)) {
      return new Response("Forbidden", { status: 403 });
    }

    const target = rebuildAllowlistedUrl(request, allowedHost, canonicalPath);
    if (target.hostname !== allowedHost || !pathAllowed(target.pathname)) {
      return new Response("Forbidden", { status: 403 });
    }

    const init: RequestInit = {
      method,
      headers: forwardHeaders(request),
      redirect: "manual",
      // Preserve x402 overall deadline / cancellation across the binding hop.
      signal: request.signal,
    };
    if (method !== "GET" && method !== "HEAD") {
      init.body = request.body;
      // Required for streaming request bodies on the Workers runtime.
      (init as RequestInit & { duplex?: "half" }).duplex = "half";
    }

    const fetchImpl = Reflect.get(globalThis, "fetch");
    if (typeof fetchImpl !== "function") {
      return new Response("Fetch unavailable", { status: 500 });
    }
    const requestId = request.headers.get("x-request-id")?.trim() || "-";
    let upstream: Response;
    try {
      upstream = (await Reflect.apply(fetchImpl, globalThis, [
        target,
        init,
      ])) as Response;
    } catch (error) {
      console.warn(
        `[registry-gateway-proxy] event=upstream_fetch_throw method=${method} path=${canonicalPath} request_id=${requestId}`,
      );
      throw error;
    }
    // Ops visibility without CF invocation header dumps (AppSec MEDIUM on #97).
    console.warn(
      `[registry-gateway-proxy] event=upstream_response method=${method} path=${canonicalPath} status=${upstream.status} request_id=${requestId}`,
    );
    return upstream;
  },
};
