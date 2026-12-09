import { describe, expect, it } from "vitest";
import {
  assertAllowedToolsCall,
  extractToolsCallName,
} from "../src/tool-allowlist";

describe("tool-allowlist", () => {
  it("rejects tools/call without params.name", () => {
    expect(extractToolsCallName({ method: "tools/call" }).ok).toBe(false);
    expect(
      extractToolsCallName({
        method: "tools/call",
        params: {},
      }),
    ).toEqual({ ok: false, reason: "tools_call_missing_name" });
  });

  it("accepts spaced-safe allowlisted names", () => {
    expect(
      assertAllowedToolsCall({
        method: "tools/call",
        body: {
          method: "tools/call",
          params: { name: "get_network_overview", arguments: {} },
        },
        allowedTools: ["get_network_overview"],
      }),
    ).toEqual({ ok: true, name: "get_network_overview" });
  });

  it("rejects names outside the allowlist", () => {
    expect(
      assertAllowedToolsCall({
        method: "tools/call",
        body: {
          method: "tools/call",
          params: { name: "evil_tool" },
        },
        allowedTools: ["get_network_overview"],
      }),
    ).toEqual({ ok: false, reason: "tools_call_name_not_allowed" });
  });

  it("fails closed when allowlist is empty for tools/call", () => {
    expect(
      assertAllowedToolsCall({
        method: "tools/call",
        body: {
          method: "tools/call",
          params: { name: "get_network_overview" },
        },
        allowedTools: [],
      }),
    ).toEqual({ ok: false, reason: "tools_call_allowlist_unconfigured" });
  });

  it("requires name only when allowlist is omitted", () => {
    expect(
      assertAllowedToolsCall({
        method: "tools/call",
        body: {
          method: "tools/call",
          params: { name: "get_network_overview" },
        },
        allowedTools: undefined,
      }),
    ).toEqual({ ok: true, name: "get_network_overview" });
  });

  it("ignores non-tools/call methods", () => {
    expect(
      assertAllowedToolsCall({
        method: "initialize",
        body: { method: "initialize" },
        allowedTools: undefined,
      }),
    ).toEqual({ ok: true, name: null });
  });
});
