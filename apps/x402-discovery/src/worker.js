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
  return new Response(route.body, { status: 200, headers });
}

export default {
  async fetch(request) {
    const method = request.method.toUpperCase();

    if (method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          Allow: "GET, HEAD",
          ...DISCOVERY_CORS,
        },
      });
    }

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
