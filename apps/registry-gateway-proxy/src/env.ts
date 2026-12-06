export type ProxyEnv = {
  ALLOWED_REGISTRY_HOST?: string;
  SERVICE_NAME?: string;
};

/** Ops pin — runtime host must match this constant (AppSec Info). */
export const PINNED_ALLOWED_REGISTRY_HOST = "mcp-gateway.rynocrypto.com";

/**
 * Resolve the allowlisted registry hostname.
 * Missing/blank config returns "" so the Worker fails closed (500) until
 * wrangler vars pin an explicit host — no implicit default host.
 * Non-empty values that do not equal PINNED_ALLOWED_REGISTRY_HOST also
 * resolve to "" (fail closed).
 */
export function allowedRegistryHost(env: ProxyEnv): string {
  const raw = env.ALLOWED_REGISTRY_HOST?.trim().toLowerCase() ?? "";
  if (raw.length === 0) {
    return "";
  }
  const normalized = raw.replace(/\.$/, "");
  if (normalized !== PINNED_ALLOWED_REGISTRY_HOST) {
    return "";
  }
  return normalized;
}
