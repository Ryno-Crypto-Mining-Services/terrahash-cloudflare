import { describe, expect, it, vi } from "vitest";
import { teardownRegistryMcpSession } from "../src/upstream/mcp-session";

describe("MCP session DELETE teardown", () => {
  it("treats DELETE 405 as successful teardown (no warn)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => new Response(null, { status: 405 }));
    await teardownRegistryMcpSession({
      fetchImpl,
      targetUrl: "http://127.0.0.1:9/registry/btc-insights/",
      baseHeaders: new Headers({ authorization: "Bearer t" }),
      sessionId: "sess-1",
      signal: AbortSignal.timeout(2_000),
      protocolVersion: "2025-06-18",
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("warns on unexpected DELETE status", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await teardownRegistryMcpSession({
      fetchImpl: async () => new Response(null, { status: 500 }),
      targetUrl: "http://127.0.0.1:9/registry/btc-insights/",
      baseHeaders: new Headers({ authorization: "Bearer t" }),
      sessionId: "sess-1",
      signal: AbortSignal.timeout(2_000),
      protocolVersion: "2025-06-18",
    });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
