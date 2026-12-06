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
 */

import type { ProxyEnv } from "./env";
import { allowedRegistryHost } from "./env";

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  // Framing/routing: binding Request may carry Host of this Worker and a
  // Content-Length that no longer matches a streamed body. Match x402
  // forwarder strip list so upstream sees the rebuilt URL host only.
  "host",
  "content-length",
  "accept-encoding",
  "cf-connecting-ip",
  "cf-ray",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "forwarded",
]);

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

function forwardHeaders(request: Request): Headers {
  const headers = new Headers();
  for (const [name, value] of request.headers) {
    if (HOP_BY_HOP.has(name.toLowerCase())) {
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

    const target = rebuildAllowlistedUrl(request, allowedHost);
    if (target.hostname !== allowedHost) {
      return new Response("Forbidden", { status: 403 });
    }

    const method = request.method.toUpperCase();
    const init: RequestInit = {
      method,
      headers: forwardHeaders(request),
      redirect: "manual",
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
