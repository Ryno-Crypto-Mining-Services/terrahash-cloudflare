/**
 * Shared GTM / GA4 bootstrap for rynocrypto.com and discovery.rynocrypto.com.
 *
 * Container GTM-KQ3Q5QKN publishes GA4 Measurement ID G-95ZJ9RX6JZ. GTM only
 * fires its Initialization / Page View triggers after dataLayer receives
 * `{ 'gtm.start': …, event: 'gtm.js' }` — a bare gtag('js') helper is not enough.
 */

export const GTM_CONTAINER_ID = "GTM-KQ3Q5QKN";
export const GTM_GA4_MEASUREMENT_ID = "G-95ZJ9RX6JZ";

/** Self-hosted bootstrap path (CSP script-src 'self'; no unsafe-inline). */
export const GTM_BOOTSTRAP_PATH = "/gtm-bootstrap.js";

/**
 * Exact browser bootstrap: push gtm.start, then load the published container.
 * Kept as a string so rynocrypto-site and x402-discovery serve identical bytes.
 */
export const GTM_BOOTSTRAP_JS = `(function (w, d, s, l, i) {
  w[l] = w[l] || [];
  w[l].push({ "gtm.start": new Date().getTime(), event: "gtm.js" });
  var f = d.getElementsByTagName(s)[0],
    j = d.createElement(s),
    dl = l != "dataLayer" ? "&l=" + l : "";
  j.async = true;
  j.src = "https://www.googletagmanager.com/gtm.js?id=" + i + dl;
  f.parentNode.insertBefore(j, f);
})(window, document, "script", "dataLayer", "${GTM_CONTAINER_ID}");
`;

/** Head tag that loads the self-hosted bootstrap (which then loads gtm.js). */
export const GTM_HEAD_SNIPPET = `<script src="${GTM_BOOTSTRAP_PATH}"></script>`;

/**
 * Standard GTM noscript iframe (JS-disabled fallback). Omits inline style so
 * CSP style-src 'self' stays strict; height/width 0 hide the frame.
 */
export const GTM_NOSCRIPT_SNIPPET = `<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=${GTM_CONTAINER_ID}" height="0" width="0" title="Google Tag Manager"></iframe></noscript>`;

/** CSP host lists — no 'unsafe-inline'. */
export const GTM_SCRIPT_HOSTS =
  "https://www.googletagmanager.com https://*.googletagmanager.com https://www.google-analytics.com https://*.google-analytics.com https://*.analytics.google.com";
export const GTM_CONNECT_HOSTS =
  "https://www.googletagmanager.com https://*.googletagmanager.com https://www.google-analytics.com https://*.google-analytics.com https://*.analytics.google.com";
export const GTM_IMG_HOSTS =
  "https://www.googletagmanager.com https://*.googletagmanager.com https://www.google-analytics.com https://*.google-analytics.com https://*.analytics.google.com";
export const GTM_FRAME_HOSTS =
  "https://www.googletagmanager.com https://*.googletagmanager.com";
