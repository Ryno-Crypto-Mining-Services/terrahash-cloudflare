const requestIdHeader = "X-Request-ID";

export function jsonResponse(
  body: unknown,
  status: number,
  requestId: string,
  headers: HeadersInit = {},
): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set(requestIdHeader, requestId);
  responseHeaders.set("X-Content-Type-Options", "nosniff");
  responseHeaders.set("Cache-Control", "no-store");
  responseHeaders.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), {
    status,
    headers: responseHeaders,
  });
}

export function textResponse(
  body: string,
  status: number,
  requestId: string,
  headers: HeadersInit = {},
): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set(requestIdHeader, requestId);
  responseHeaders.set("X-Content-Type-Options", "nosniff");
  responseHeaders.set("Content-Type", "text/plain; charset=utf-8");
  return new Response(body, { status, headers: responseHeaders });
}

export function withRequestId(upstream: Response, requestId: string): Response {
  const headers = new Headers(upstream.headers);
  headers.set(requestIdHeader, requestId);
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}
