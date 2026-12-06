/**
 * Cloudflare Workers version_metadata binding → client/ops visibility.
 *
 * Staging only (binding present): expose script version UUID so DevOps can
 * verify which deploy served a Gate 2 request. Production omits the binding.
 * Never emit upload tags (free-text operator notes).
 */

export type WorkerVersionMetadata = {
  id: string;
  tag?: string;
  timestamp?: string;
};

/** Response + log header for the live script version UUID (staging). */
export const WORKER_VERSION_HEADER = "X-TerraHash-Worker-Version";
/**
 * Reserved former tag header — always stripped, never set (AppSec Lead 1).
 * Kept so spoofed upstream values are deleted.
 */
export const WORKER_VERSION_TAG_HEADER = "X-TerraHash-Worker-Version-Tag";

export type DeployMetaEnv = {
  CF_VERSION_METADATA?: WorkerVersionMetadata;
};

/**
 * Drop version ids that contain CR/LF/NUL or other ASCII controls so
 * Headers.set / healthz never throw (AppSec L1 / workerd).
 */
export function sanitizeWorkerVersionId(
  raw: string | undefined,
): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const id = raw.trim();
  if (id.length === 0) {
    return undefined;
  }
  for (let i = 0; i < id.length; i += 1) {
    const code = id.charCodeAt(i);
    // Reject NUL, CR, LF, and all other C0 controls + DEL.
    if (code <= 0x1f || code === 0x7f) {
      return undefined;
    }
  }
  return id;
}

export function workerVersionId(env: DeployMetaEnv): string | undefined {
  return sanitizeWorkerVersionId(env.CF_VERSION_METADATA?.id);
}

/**
 * Attach deploy identity headers. Always strips reserved version headers first
 * so upstream/caller values cannot spoof deploy identity. Sets version id only
 * when the staging (or test) binding is present and the id is safe; never sets
 * the tag header.
 */
export function attachWorkerDeployHeaders(
  response: Response,
  env: DeployMetaEnv,
): Response {
  const headers = new Headers(response.headers);
  headers.delete(WORKER_VERSION_HEADER);
  headers.delete(WORKER_VERSION_TAG_HEADER);
  const versionId = workerVersionId(env);
  if (versionId) {
    headers.set(WORKER_VERSION_HEADER, versionId);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Fixed-string ops telemetry only — never log tokens, bodies, or PII. */
export function logWorkerDeployEvent(
  event: string,
  fields: {
    requestId: string;
    versionId?: string;
    status?: number;
    reason?: string;
    stage?: string;
    contentType?: string;
  },
): void {
  const parts = [
    `[x402-deploy] event=${event}`,
    `request_id=${fields.requestId}`,
  ];
  if (fields.versionId) {
    parts.push(`version_id=${fields.versionId}`);
  }
  if (typeof fields.status === "number") {
    parts.push(`status=${fields.status}`);
  }
  if (fields.stage) {
    parts.push(`stage=${fields.stage}`);
  }
  if (fields.contentType) {
    // Media type only — strip parameters that could carry tokens.
    const mediaType = fields.contentType.split(";", 1)[0]?.trim() || "unknown";
    parts.push(`content_type=${mediaType}`);
  }
  if (fields.reason) {
    parts.push(`reason=${fields.reason}`);
  }
  console.warn(parts.join(" "));
}
