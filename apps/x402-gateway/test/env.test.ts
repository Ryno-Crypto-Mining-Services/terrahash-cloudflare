import { describe, expect, it } from "vitest";
import {
  cdpCredentialsPresent,
  isAllowedFacilitatorEndpoint,
  isValidPayToAddress,
  PAID_PING_PATH,
  PAID_PING_ROUTE,
  pathBArmed,
  resolveCdpConfig,
  settleMode,
} from "../src/env";

describe("x402 env resolution", () => {
  it("defaults settle mode to stub", () => {
    expect(settleMode({})).toBe("stub");
    expect(settleMode({ X402_SETTLE_MODE: "STUB" })).toBe("stub");
    expect(settleMode({ X402_SETTLE_MODE: "cdp" })).toBe("cdp");
  });

  it("accepts legacy and modern CDP key binding names", () => {
    expect(
      cdpCredentialsPresent({
        CDP_API_KEY: "key-id",
        CDP_API_SECRET: "secret",
        PAY_TO_ADDRESS: "0x0000000000000000000000000000000000000001",
      }),
    ).toBe(true);
    expect(
      cdpCredentialsPresent({
        CDP_API_KEY_ID: "key-id",
        CDP_API_KEY_SECRET: "secret",
        PAY_TO_ADDRESS: "0x0000000000000000000000000000000000000001",
      }),
    ).toBe(true);
    expect(
      cdpCredentialsPresent({
        CDP_API_KEY: "key-id",
        CDP_API_SECRET: "secret",
      }),
    ).toBe(false);
  });

  it("validates pay-to and facilitator endpoint", () => {
    expect(
      isValidPayToAddress("0x0000000000000000000000000000000000000001"),
    ).toBe(true);
    expect(isValidPayToAddress("not-an-address")).toBe(false);
    expect(
      isAllowedFacilitatorEndpoint(
        "https://api.cdp.coinbase.com/platform/v2/x402",
      ),
    ).toBe(true);
    expect(
      isAllowedFacilitatorEndpoint("https://evil.example/platform/v2/x402"),
    ).toBe(false);
    expect(isAllowedFacilitatorEndpoint("https://x402.org/facilitator")).toBe(
      false,
    );
  });

  it("defines method-prefixed @x402 route key", () => {
    expect(PAID_PING_ROUTE).toBe(`GET ${PAID_PING_PATH}`);
    expect(PAID_PING_ROUTE.startsWith("GET ")).toBe(true);
  });

  it("arms Path B only when mode is cdp and secrets resolve", () => {
    const secrets = {
      CDP_API_KEY: "key-id",
      CDP_API_SECRET: "secret",
      PAY_TO_ADDRESS: "0x0000000000000000000000000000000000000001",
    };
    expect(pathBArmed({ ...secrets, X402_SETTLE_MODE: "stub" })).toBe(false);
    expect(pathBArmed({ ...secrets, X402_SETTLE_MODE: "cdp" })).toBe(true);
    expect(pathBArmed({ X402_SETTLE_MODE: "cdp" })).toBe(false);

    const resolved = resolveCdpConfig({ ...secrets, X402_SETTLE_MODE: "cdp" });
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.config.facilitatorEndpoint).toBe(
        "https://api.cdp.coinbase.com/platform/v2/x402",
      );
      expect(resolved.config.payToAddress).toBe(
        "0x0000000000000000000000000000000000000001",
      );
    }
  });
});
