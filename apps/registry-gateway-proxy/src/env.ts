export type ProxyEnv = {
  ALLOWED_REGISTRY_HOST?: string;
  SERVICE_NAME?: string;
};

/**
 * Resolve the allowlisted registry hostname.
 * Missing/blank config returns "" so the Worker fails closed (500) until
 * wrangler vars pin an explicit host — no implicit default host.
 */
export function allowedRegistryHost(env: ProxyEnv): string {
  const raw = env.ALLOWED_REGISTRY_HOST?.trim().toLowerCase() ?? "";
  if (raw.length === 0) {
    return "";
  }
  return raw.replace(/\.$/, "");
}
