const rawUrl = process.env.CLOUDFLARE_WORKER_URL;
if (!rawUrl)
  throw new Error(
    "CLOUDFLARE_WORKER_URL is not configured for this environment.",
  );

const url = new URL(rawUrl);
if (
  url.protocol !== "https:" ||
  url.username ||
  url.password ||
  url.search ||
  url.hash
) {
  throw new Error(
    "CLOUDFLARE_WORKER_URL must be a plain HTTPS origin or path.",
  );
}
url.pathname = `${url.pathname.replace(/\/+$/, "")}/healthz`;

const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
if (response.status !== 200 || response.headers.get("X-Request-ID") === null) {
  throw new Error(
    `Configured health check failed with HTTP ${response.status}.`,
  );
}
const body = await response.json();
if (body.status !== "ok")
  throw new Error("Configured Worker health response was unexpected.");
console.log("Configured Worker health check passed.");
