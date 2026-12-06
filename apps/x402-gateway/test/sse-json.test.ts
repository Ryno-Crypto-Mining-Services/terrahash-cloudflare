import { describe, expect, it } from "vitest";
import {
  coerceSingleEventSseToJsonRpc,
  disposeStreamingUpstream,
  parseSseDataEvents,
} from "../src/upstream/sse-json";

describe("sse-json coerce", () => {
  it("parses single and multi data events", () => {
    expect(
      parseSseDataEvents('data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n'),
    ).toEqual(['{"jsonrpc":"2.0","id":1,"result":{}}']);
    expect(
      parseSseDataEvents(
        'data: {"a":1}\n\ndata: {"b":2}\n\n',
      ),
    ).toHaveLength(2);
  });

  it("coerces a single JSON-RPC SSE event", () => {
    const out = coerceSingleEventSseToJsonRpc(
      'data: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n\n',
    );
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.payload.result).toEqual({ ok: true });
    }
  });

  it("rejects multi-event SSE", () => {
    const out = coerceSingleEventSseToJsonRpc(
      'data: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n\n' +
        'data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n',
    );
    expect(out).toEqual({ ok: false, reason: "sse_multi_event" });
  });

  it("disposeStreamingUpstream converts single-event SSE to JSON", async () => {
    const upstream = new Response(
      'data: {"jsonrpc":"2.0","id":7,"result":{"n":1}}\n\n',
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
    const disposition = await disposeStreamingUpstream(upstream);
    expect(disposition.kind).toBe("json");
    if (disposition.kind === "json") {
      expect(disposition.response.headers.get("content-type")).toBe(
        "application/json",
      );
      const body = (await disposition.response.json()) as {
        id?: number;
        result?: { n?: number };
      };
      expect(body.id).toBe(7);
      expect(body.result?.n).toBe(1);
    }
  });

  it("disposeStreamingUpstream rejects multi-event SSE", async () => {
    const upstream = new Response(
      'data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n' +
        'data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n',
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
    const disposition = await disposeStreamingUpstream(upstream);
    expect(disposition).toEqual({
      kind: "reject",
      reason: "sse_multi_event",
      contentType: "text/event-stream",
    });
  });

  it("passes application/json through", async () => {
    const upstream = new Response('{"jsonrpc":"2.0","id":1,"result":{}}', {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    const disposition = await disposeStreamingUpstream(upstream);
    expect(disposition.kind).toBe("passthrough");
  });
});
