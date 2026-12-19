/**
 * rynocrypto-site GTM / GA4 wiring. Snippet + CSP hosts come from the shared
 * bootstrap so discovery.rynocrypto.com stays byte-identical.
 */
export {
  GTM_BOOTSTRAP_JS,
  GTM_BOOTSTRAP_PATH,
  GTM_CONNECT_HOSTS,
  GTM_CONTAINER_ID,
  GTM_FRAME_HOSTS,
  GTM_GA4_MEASUREMENT_ID,
  GTM_HEAD_SNIPPET,
  GTM_IMG_HOSTS,
  GTM_NOSCRIPT_SNIPPET,
  GTM_SCRIPT_HOSTS,
} from "../../scripts/lib/gtm-tracking.mjs";
