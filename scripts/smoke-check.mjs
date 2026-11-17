import {
  accessServiceAuthHeaders,
  resolveSmokeHealthUrl,
  smokeFetchInit,
  smokeRequestHeaders,
} from "./lib/smoke-check.mjs";

const url = resolveSmokeHealthUrl(process.env.CLOUDFLARE_WORKER_URL);
const auth = accessServiceAuthHeaders(process.env);
const headers = smokeRequestHeaders(auth);

const response = await fetch(url, smokeFetchInit(headers));
if (response.status !== 200 || response.headers.get("X-Request-ID") === null) {
  throw new Error(
    `Configured health check failed with HTTP ${response.status}.`,
  );
}
const body = await response.json();
if (body.status !== "ok")
  throw new Error("Configured Worker health response was unexpected.");
console.log("Configured Worker health check passed.");
