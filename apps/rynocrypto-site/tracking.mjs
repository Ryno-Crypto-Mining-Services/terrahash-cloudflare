import { createHash } from "node:crypto";

// Exact bytes between the second <script>…</script> tags of the requested
// head snippet. Leading/trailing newlines must stay stable for the CSP hash.
export const GTM_INLINE_SCRIPT = `
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
`;

export const GTM_INLINE_SCRIPT_SHA256 = `'sha256-${createHash("sha256")
  .update(GTM_INLINE_SCRIPT)
  .digest("base64")}'`;

/** Verbatim head snippet requested for rynocrypto.com HTML pages. */
export const GTM_HEAD_SNIPPET = `<script async src="https://www.googletagmanager.com/gtm.js?id=GTM-KQ3Q5QKN"></script>
<script>${GTM_INLINE_SCRIPT}</script>`;

/** Hosts required for GTM bootstrap + GA collection endpoints. */
export const GTM_SCRIPT_HOSTS = "https://www.googletagmanager.com";
export const GTM_CONNECT_HOSTS =
  "https://www.googletagmanager.com https://www.google-analytics.com https://*.google-analytics.com https://*.analytics.google.com";
export const GTM_IMG_HOSTS =
  "https://www.googletagmanager.com https://www.google-analytics.com https://*.google-analytics.com https://*.analytics.google.com";
