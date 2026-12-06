/**
 * Same-account REGISTRY_GATEWAY Fetcher target (TA-345 option 2).
 *
 * x402-gateway service-binds here for settle-armed registry MCP hops so
 * Keycloak public fetch and registry forward use distinct outbound pools.
 * Service bindings may rewrite the Request hostname to this Worker name —
 * rebuild https://ALLOWED_REGISTRY_HOST + path/query before upstream fetch.
 *
 * Staging-only ops pin today; production script exists but is unbound until
 * Elvis yes. No Access/DNS/Tunnel changes. Never log bodies or credentials.
 *
 * AppSec #90: path prefix + method allowlist + header allowlist (default-deny).
 */

import type { ProxyEnv } from "./env";
import { allowedRegistryHost } from "./env";

/** MCP registry path pin — x402 only forwards under /registry/. */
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

function rebuildAllowlistedUrl(request: Request, allowedHost: string): URL {
  const incoming = new URL(request.url);
  const target = new URL(incoming.href);
  target.protocol = "https:";
  target.hostname = allowedHost;
  target.port = "";
  target.username = "";
  target.password = "";
  return target;
}

function pathAllowed(pathname: string): boolean {
  return pathname === "/registry" || pathname.startsWith(ALLOWED_PATH_PREFIX);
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
    if (!pathAllowed(incoming.pathname)) {
      return new Response("Forbidden", { status: 403 });
    }

    const target = rebuildAllowlistedUrl(request, allowedHost);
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
    return Reflect.apply(fetchImpl, globalThis, [
      target,
      init,
    ]) as Promise<Response>;
  },
};
