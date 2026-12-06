/**
 * Coerce single-event MCP Streamable HTTP SSE into JSON-RPC for JSON-only
 * Gate 2 clients. Dual Accept on the registry hop can still yield
 * text/event-stream; public clients send Accept: application/json and must
 * not receive raw SSE (PR #81). Multi-event / progress streams stay fail-closed.
 */

export type SseCoerceReason =
  | "sse_empty"
  | "sse_multi_event"
  | "sse_invalid_json"
  | "sse_not_jsonrpc"
  | "sse_read_failed";

export type SseCoerceResult =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; reason: SseCoerceReason };

/**
 * Extract `data:` payloads from an SSE body. Ignores comments / event/id
 * fields. Consecutive data lines in one event are joined with `\n` (SSE spec).
 */
export function parseSseDataEvents(text: string): string[] {
  const events: string[] = [];
  let dataLines: string[] = [];
  const flush = (): void => {
    if (dataLines.length === 0) {
      return;
    }
    events.push(dataLines.join("\n"));
    dataLines = [];
  };
  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine === "") {
      flush();
      continue;
    }
    if (rawLine.startsWith(":")) {
      continue;
    }
    if (rawLine.startsWith("data:")) {
      dataLines.push(rawLine.slice(5).replace(/^\s/, ""));
      continue;
    }
    // Other fields (event:, id:, retry:) end the pending data block only on blank.
  }
  flush();
  return events;
}

function isJsonRpcObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return record.jsonrpc === "2.0";
}

/** Coerce a full SSE text body into one JSON-RPC object, or a typed reject. */
export function coerceSingleEventSseToJsonRpc(text: string): SseCoerceResult {
  const events = parseSseDataEvents(text);
  if (events.length === 0) {
    return { ok: false, reason: "sse_empty" };
  }
  if (events.length > 1) {
    return { ok: false, reason: "sse_multi_event" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(events[0]!);
  } catch {
    return { ok: false, reason: "sse_invalid_json" };
  }
  if (!isJsonRpcObject(parsed)) {
    return { ok: false, reason: "sse_not_jsonrpc" };
  }
  return { ok: true, payload: parsed };
}

export type StreamingUpstreamDisposition =
  | { kind: "passthrough"; response: Response }
  | {
      kind: "json";
      response: Response;
      contentType: string;
    }
  | {
      kind: "reject";
      reason: SseCoerceReason;
      contentType: string;
    };

/**
 * When upstream is SSE/NDJSON, try single-event JSON-RPC coercion.
 * Non-streaming responses pass through unchanged.
 */
export async function disposeStreamingUpstream(
  upstream: Response,
): Promise<StreamingUpstreamDisposition> {
  const contentType = upstream.headers.get("content-type") ?? "";
  const lower = contentType.toLowerCase();
  const isSse = lower.includes("text/event-stream");
  const isNdjson = lower.includes("application/x-ndjson");
  if (!isSse && !isNdjson) {
    return { kind: "passthrough", response: upstream };
  }

  let text: string;
  try {
    text = await upstream.text();
  } catch {
    return {
      kind: "reject",
      reason: "sse_read_failed",
      contentType: contentType || "unknown",
    };
  }

  if (isNdjson) {
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length === 0) {
      return {
        kind: "reject",
        reason: "sse_empty",
        contentType: contentType || "unknown",
      };
    }
    if (lines.length > 1) {
      return {
        kind: "reject",
        reason: "sse_multi_event",
        contentType: contentType || "unknown",
      };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(lines[0]!);
    } catch {
      return {
        kind: "reject",
        reason: "sse_invalid_json",
        contentType: contentType || "unknown",
      };
    }
    if (!isJsonRpcObject(parsed)) {
      return {
        kind: "reject",
        reason: "sse_not_jsonrpc",
        contentType: contentType || "unknown",
      };
    }
    return {
      kind: "json",
      contentType: contentType || "application/x-ndjson",
      response: new Response(JSON.stringify(parsed), {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: {
          "content-type": "application/json",
        },
      }),
    };
  }

  const coerced = coerceSingleEventSseToJsonRpc(text);
  if (!coerced.ok) {
    return {
      kind: "reject",
      reason: coerced.reason,
      contentType: contentType || "text/event-stream",
    };
  }
  return {
    kind: "json",
    contentType: contentType || "text/event-stream",
    response: new Response(JSON.stringify(coerced.payload), {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: {
        "content-type": "application/json",
      },
    }),
  };
}
