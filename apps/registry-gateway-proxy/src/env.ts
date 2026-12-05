export type ProxyEnv = {
  ALLOWED_REGISTRY_HOST?: string;
  SERVICE_NAME?: string;
};

const DEFAULT_ALLOWED_HOST = "mcp-gateway.rynocrypto.com";

export function allowedRegistryHost(env: ProxyEnv): string {
  const raw = env.ALLOWED_REGISTRY_HOST?.trim().toLowerCase() ?? "";
  if (raw.length === 0) {
    return DEFAULT_ALLOWED_HOST;
  }
  return raw.replace(/\.$/, "");
}
