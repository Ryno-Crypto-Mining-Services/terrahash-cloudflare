import { createBetaHandler, PAGE_CSP } from "./beta-handler.mjs";

// This bounded, ephemeral limiter is shared only within this development isolate.
const handleBeta = createBetaHandler();

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === "www.rynocrypto.com") {
      url.protocol = "https:";
      url.hostname = "rynocrypto.com";
      return new Response(null, {
        status: 301,
        headers: {
          Location: url.href,
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "strict-origin-when-cross-origin",
        },
      });
    }
    if (
      request.method === "POST" &&
      (url.pathname === "/beta" || url.pathname === "/beta/")
    ) {
      return new Response(null, {
        status: 303,
        headers: {
          Location: "/beta",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "strict-origin-when-cross-origin",
        },
      });
    }
    const beta = await handleBeta(request, env);
    if (beta) return beta;
    const asset = await env.ASSETS.fetch(request);
    // Conditional hits already carry their own headers; re-wrapping their
    // null body throws, so pass 304 responses through untouched.
    if (asset.status === 304) return asset;
    const response = new Response(asset.body, asset);
    // Static .txt assets are text/plain; pin charset so the RFC 9116 file
    // stays text/plain; charset=utf-8 even if the asset response omits it.
    if (
      asset.status === 200 &&
      (url.pathname === "/.well-known/security.txt" ||
        url.pathname === "/llms.txt" ||
        url.pathname === "/llms-full.txt")
    ) {
      response.headers.set("Content-Type", "text/plain; charset=utf-8");
    }
    response.headers.set("Content-Security-Policy", PAGE_CSP);
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    return response;
  },
};
