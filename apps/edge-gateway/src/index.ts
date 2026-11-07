const requestIdHeader = "X-Request-ID";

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

export default {
  async fetch(request: Request, env: Cloudflare.Env): Promise<Response> {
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

    return response("Not Found", 404, requestId, {
      "Content-Type": "text/plain; charset=utf-8",
    });
  },
};
