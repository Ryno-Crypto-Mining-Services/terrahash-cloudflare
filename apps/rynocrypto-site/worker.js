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
    if (request.method === "POST" && url.pathname === "/beta") {
      return new Response(null, {
        status: 303,
        headers: {
          Location: "/beta",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "strict-origin-when-cross-origin",
        },
      });
    }
    return env.ASSETS.fetch(request);
  },
};
