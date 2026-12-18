/**
 * Post-deploy read-only smoke for rynocrypto-site (apex + www + robots.txt).
 */
const SMOKE_USER_AGENT =
  "Mozilla/5.0 (compatible; TerraHashGate2/1.0; +https://rynocrypto.com)";

const targets = [
  process.env.RYNOCRYPTO_APEX_URL || "https://rynocrypto.com/",
  process.env.RYNOCRYPTO_WWW_URL || "https://www.rynocrypto.com/",
  process.env.RYNOCRYPTO_ROBOTS_URL || "https://rynocrypto.com/robots.txt",
];

for (const url of targets) {
  const response = await fetch(url, {
    method: "GET",
    headers: { "User-Agent": SMOKE_USER_AGENT },
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  // Follow a single apex→www (or reverse) redirect if present, but require a
  // final 200 on the effective target for marketing pages.
  let status = response.status;
  if (status >= 300 && status < 400) {
    const location = response.headers.get("location");
    if (!location) {
      throw new Error(`${url} redirected without Location (HTTP ${status})`);
    }
    const next = await fetch(new URL(location, url), {
      method: "GET",
      headers: { "User-Agent": SMOKE_USER_AGENT },
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    status = next.status;
  }
  if (status !== 200) {
    throw new Error(`${url} expected 200, got ${status}`);
  }
  console.log(`${url} ok (200)`);
}
