/**
 * Cloudflare Workers version_metadata binding → client/ops visibility.
 *
 * DevOps cannot verify which staging deploy served a request from Hermes
 * alone; expose the Worker version id on responses and structured logs.
 */

export type WorkerVersionMetadata = {
  id: string;
  tag?: string;
  timestamp?: string;
};

/** Response + log header for the live script version UUID. */
export const WORKER_VERSION_HEADER = "X-TerraHash-Worker-Version";
/** Optional annotated tag from the version upload (may be empty). */
export const WORKER_VERSION_TAG_HEADER = "X-TerraHash-Worker-Version-Tag";

export type DeployMetaEnv = {
  CF_VERSION_METADATA?: WorkerVersionMetadata;
};

export function workerVersionId(env: DeployMetaEnv): string | undefined {
  const id = env.CF_VERSION_METADATA?.id?.trim();
  return id && id.length > 0 ? id : undefined;
}

export function workerVersionTag(env: DeployMetaEnv): string | undefined {
  const tag = env.CF_VERSION_METADATA?.tag?.trim();
  return tag && tag.length > 0 ? tag : undefined;
}

/**
 * Attach deploy identity headers. Always strips reserved version headers first
 * so upstream/caller values cannot spoof deploy identity when the binding is
 * absent or has no tag. Safe on any Response (new object; markers already
 * consumed upstream of this wrap).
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
    const tag = workerVersionTag(env);
    if (tag) {
      headers.set(WORKER_VERSION_TAG_HEADER, tag);
    }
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
  if (fields.reason) {
    parts.push(`reason=${fields.reason}`);
  }
  console.warn(parts.join(" "));
}
