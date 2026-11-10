import { buildOriginRequest, shouldProxyPath } from "./origin";
import type { OriginProxyEnv } from "./origin";

const requestIdHeader = "X-Request-ID";

type WorkerEnv = Cloudflare.Env & OriginProxyEnv;

function response(
  body: BodyInit | null,
  status: number,
  requestId: string,
  headers: HeadersInit = {},
): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set(requestIdHeader, requestId);
  responseHeaders.set("X-Content-Type-Options", "nosniff");
  return new Response(body, { status, headers: responseHeaders });
}

async function withRequestId(
  upstream: Response,
  requestId: string,
): Promise<Response> {
  const headers = new Headers(upstream.headers);
  headers.set(requestIdHeader, requestId);
  headers.set("X-Content-Type-Options", "nosniff");
  const body = await upstream.arrayBuffer();
  return new Response(body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}

async function proxyAuthenticatedOrigin(
  request: Request,
  env: WorkerEnv,
  requestId: string,
): Promise<Response> {
  const originRequest = await buildOriginRequest(request, env, requestId);
  if (originRequest === null) {
    // Proxy path matched but origin URL or shared secret is not configured.
    return response(
      JSON.stringify({
        error: "origin_proxy_unconfigured",
        detail:
          "ORIGIN_BASE_URL and ORIGIN_AUTH_SECRET are required to forward",
      }),
      503,
      requestId,
      {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
      },
    );
  }

  try {
    const upstream = await fetch(originRequest);
    return withRequestId(upstream, requestId);
  } catch {
    return response(
      JSON.stringify({
        error: "origin_unreachable",
        detail: "authenticated origin forward failed",
      }),
      502,
      requestId,
      {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
      },
    );
  }
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const requestId = crypto.randomUUID();
    const url = new URL(request.url);

    if (url.pathname === "/healthz") {
      if (request.method !== "GET") {
        return response(null, 405, requestId, { Allow: "GET" });
      }
      return response(JSON.stringify({ status: "ok" }), 200, requestId, {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
      });
    }

    if (url.pathname === "/demo.json") {
      if (request.method !== "GET") {
        return response(null, 405, requestId, { Allow: "GET" });
      }
      const assetUrl = new URL(request.url);
      assetUrl.pathname = "/demo.json";
      const asset = await env.ASSETS.fetch(new Request(assetUrl));
      if (!asset.ok) {
        return response(null, 404, requestId);
      }
      return response(await asset.arrayBuffer(), 200, requestId, {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
      });
    }

    if (shouldProxyPath(url.pathname, env)) {
      return proxyAuthenticatedOrigin(request, env, requestId);
    }

    return response("Not Found", 404, requestId, {
      "Content-Type": "text/plain; charset=utf-8",
    });
  },
};
