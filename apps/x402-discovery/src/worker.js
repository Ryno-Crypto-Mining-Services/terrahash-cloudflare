/**
 * terrahash-x402-discovery — static discovery only.
 * No bindings, no proxy, no payments, never HTTP 402.
 */
import { ROUTES } from "./generated/routes.mjs";

const DISCOVERY_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD",
  "Access-Control-Allow-Headers": "Accept, Content-Type",
  "Access-Control-Max-Age": "86400",
};

function normalizePath(pathname) {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.slice(0, -1);
  }
  return pathname || "/";
}

function notFound() {
  return new Response("Not Found", {
    status: 404,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=60",
      ...DISCOVERY_CORS,
    },
  });
}

function methodNotAllowed() {
  return new Response("Method Not Allowed", {
    status: 405,
    headers: {
      Allow: "GET, HEAD",
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      ...DISCOVERY_CORS,
    },
  });
}

function routeBytes(route) {
  if (route.encoding === "base64") {
    const binary = atob(route.body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  if (route.encoding) {
    throw new Error(`unsupported route encoding ${route.encoding}`);
  }
  return route.body;
}

function serve(route, method) {
  const headers = new Headers({
    "Content-Type": route.contentType,
    "Cache-Control": "public, max-age=300",
    ETag: route.etag,
    "X-Content-Type-Options": "nosniff",
    "X-TerraHash-Discovery": "static",
    ...DISCOVERY_CORS,
  });
  if (method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }
  return new Response(routeBytes(route), { status: 200, headers });
}

export default {
  async fetch(request) {
    const method = request.method.toUpperCase();

    // GET/HEAD only — including OPTIONS (no preflight success for a GET/HEAD contract).
    if (method !== "GET" && method !== "HEAD") {
      return methodNotAllowed();
    }

    const url = new URL(request.url);
    const path = normalizePath(url.pathname);
    const route = ROUTES[path];
    if (!route) {
      return notFound();
    }
    return serve(route, method);
  },
};
