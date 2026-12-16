import { describe, expect, it } from "vitest";
import {
  cdpCredentialsPresent,
  entitlementReportEnabled,
  isAllowedFacilitatorEndpoint,
  isAllowedPrice,
  isValidPayToAddress,
  mcpEventStreamChallengeReturns200,
  paidMcpBtcInsightsEnabled,
  paidMcpSessionSettleEnabled,
  PAID_PING_PATH,
  PAID_PING_ROUTE,
  PAID_PRODUCT_PATH,
  pathBArmed,
  resolveCdpConfig,
  sessionStoreBackend,
  settleMode,
} from "../src/env";

const secrets = {
  CDP_API_KEY: "key-id",
  CDP_API_SECRET: "secret",
  PAY_TO_ADDRESS: "0x0000000000000000000000000000000000000001",
};

describe("x402 env resolution", () => {
  it("defaults settle mode to stub", () => {
    expect(settleMode({})).toBe("stub");
    expect(settleMode({ X402_SETTLE_MODE: "STUB" })).toBe("stub");
    expect(settleMode({ X402_SETTLE_MODE: "cdp" })).toBe("cdp");
  });

  it("defaults session store backend to memory (durable opt-in)", () => {
    expect(sessionStoreBackend({})).toBe("memory");
    expect(sessionStoreBackend({ X402_SESSION_STORE_BACKEND: "memory" })).toBe(
      "memory",
    );
    expect(sessionStoreBackend({ X402_SESSION_STORE_BACKEND: "durable" })).toBe(
      "durable",
    );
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
        X402_PAY_TO: "0x0000000000000000000000000000000000000001",
      }),
    ).toBe(true);
    expect(
      cdpCredentialsPresent({
        CDP_API_KEY: "key-id",
        CDP_API_SECRET: "secret",
      }),
    ).toBe(false);
  });

  it("validates pay-to and facilitator endpoint edge cases", () => {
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
      isAllowedFacilitatorEndpoint(
        "https://api.cdp.coinbase.com/platform/v2/x402/",
      ),
    ).toBe(true);
    expect(
      isAllowedFacilitatorEndpoint("https://evil.example/platform/v2/x402"),
    ).toBe(false);
    expect(isAllowedFacilitatorEndpoint("https://x402.org/facilitator")).toBe(
      false,
    );
    const withUserinfo = new URL(
      "https://api.cdp.coinbase.com/platform/v2/x402",
    );
    withUserinfo.username = "user";
    withUserinfo.password = "pass";
    expect(isAllowedFacilitatorEndpoint(withUserinfo.toString())).toBe(false);
    expect(
      isAllowedFacilitatorEndpoint(
        "https://api.cdp.coinbase.com/platform/v2/x402?x=1",
      ),
    ).toBe(false);
    expect(
      isAllowedFacilitatorEndpoint(
        "https://api.cdp.coinbase.com/platform/v2/x402#frag",
      ),
    ).toBe(false);
    expect(
      isAllowedFacilitatorEndpoint(
        "https://api.cdp.coinbase.com:8443/platform/v2/x402",
      ),
    ).toBe(false);
  });

  it("bounds USD price strings", () => {
    expect(isAllowedPrice("$0.01")).toBe(true);
    expect(isAllowedPrice("$5")).toBe(true);
    expect(isAllowedPrice("$0.0001")).toBe(false);
    expect(isAllowedPrice("$5.01")).toBe(false);
    expect(isAllowedPrice("0.01")).toBe(false);
    expect(isAllowedPrice("$abc")).toBe(false);
  });

  it("defines method-prefixed @x402 route keys", () => {
    expect(PAID_PING_ROUTE).toBe(`GET ${PAID_PING_PATH}`);
    expect(PAID_PING_ROUTE.startsWith("GET ")).toBe(true);
    expect(PAID_PRODUCT_PATH).toBe("/v1/paid/insights/network-overview");
  });

  it("requires mainnet opt-in for Base mainnet", () => {
    const mainnet = {
      ...secrets,
      X402_SETTLE_MODE: "cdp",
      X402_NETWORK: "eip155:8453",
    };
    expect(resolveCdpConfig(mainnet).ok).toBe(false);
    expect(
      resolveCdpConfig({ ...mainnet, X402_MAINNET_OPT_IN: "true" }).ok,
    ).toBe(true);
  });

  it("arms Path B only when mode is cdp and secrets resolve", () => {
    expect(pathBArmed({ ...secrets, X402_SETTLE_MODE: "stub" })).toBe(false);
    expect(
      pathBArmed({
        ...secrets,
        X402_SETTLE_MODE: "cdp",
        X402_NETWORK: "eip155:84532",
      }),
    ).toBe(true);
    expect(pathBArmed({ X402_SETTLE_MODE: "cdp" })).toBe(false);

    const resolved = resolveCdpConfig({
      ...secrets,
      X402_SETTLE_MODE: "cdp",
      X402_NETWORK: "eip155:84532",
    });
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.config.facilitatorEndpoint).toBe(
        "https://api.cdp.coinbase.com/platform/v2/x402",
      );
      expect(resolved.config.payToAddress).toBe(
        "0x0000000000000000000000000000000000000001",
      );
      expect(resolved.config.price).toBe("$0.01");
      expect(resolved.config.productPrice).toBe("$0.01");
      expect(resolved.config.productEnabled).toBe(false);
      expect(resolved.config.productDeliveryReady).toBe(false);
    }
  });

  it("keeps entitlement settle-evidence reporter default-off", () => {
    expect(entitlementReportEnabled({})).toBe(false);
    expect(
      entitlementReportEnabled({ X402_ENTITLEMENT_REPORT_ENABLED: "false" }),
    ).toBe(false);
    expect(
      entitlementReportEnabled({ X402_ENTITLEMENT_REPORT_ENABLED: "true" }),
    ).toBe(true);
  });

  it("keeps paid MCP btc-insights env opt-in default-off", () => {
    expect(paidMcpBtcInsightsEnabled({})).toBe(false);
    expect(
      paidMcpBtcInsightsEnabled({
        X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "false",
      }),
    ).toBe(false);
  });

  it("requires CDP + (Sepolia | mainnet+MAINNET_OPT_IN) with the btc-insights flag", () => {
    expect(
      paidMcpBtcInsightsEnabled({
        X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
        X402_SETTLE_MODE: "cdp",
        X402_NETWORK: "eip155:84532",
      }),
    ).toBe(true);
    // Flag alone on stub / mainnet-without-opt-in stays closed.
    expect(
      paidMcpBtcInsightsEnabled({
        X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
        X402_SETTLE_MODE: "stub",
        X402_NETWORK: "eip155:8453",
      }),
    ).toBe(false);
    expect(
      paidMcpBtcInsightsEnabled({
        X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
        X402_SETTLE_MODE: "cdp",
        X402_NETWORK: "eip155:8453",
      }),
    ).toBe(false);
    expect(
      paidMcpBtcInsightsEnabled({
        X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
        X402_SETTLE_MODE: "stub",
        X402_NETWORK: "eip155:84532",
      }),
    ).toBe(false);
    // Q4 / Gate B1-analogue: mainnet + opt-in + CDP + flag opens overlay.
    expect(
      paidMcpBtcInsightsEnabled({
        X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
        X402_SETTLE_MODE: "cdp",
        X402_NETWORK: "eip155:8453",
        X402_MAINNET_OPT_IN: "true",
      }),
    ).toBe(true);
  });

  it("keeps the event-stream HTTP 200 challenge flag off by default", () => {
    expect(mcpEventStreamChallengeReturns200({})).toBe(false);
    expect(
      mcpEventStreamChallengeReturns200({
        X402_MCP_EVENT_STREAM_CHALLENGE_200: "false",
      }),
    ).toBe(false);
    expect(
      mcpEventStreamChallengeReturns200({
        X402_MCP_EVENT_STREAM_CHALLENGE_200: "true",
      }),
    ).toBe(true);
    expect(
      mcpEventStreamChallengeReturns200({
        X402_MCP_EVENT_STREAM_CHALLENGE_200: "1",
      }),
    ).toBe(true);
    expect(
      mcpEventStreamChallengeReturns200({
        X402_MCP_EVENT_STREAM_CHALLENGE_200: "yes",
      }),
    ).toBe(true);
    expect(
      mcpEventStreamChallengeReturns200({
        X402_MCP_EVENT_STREAM_CHALLENGE_200: "no",
      }),
    ).toBe(false);
  });

  it("keeps paid MCP session settle founder-gated (default-off)", () => {
    expect(paidMcpSessionSettleEnabled({})).toBe(false);
    expect(
      paidMcpSessionSettleEnabled({
        X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
        X402_PAID_MCP_SESSION_SETTLE_ENABLED: "true",
        X402_SETTLE_MODE: "cdp",
        X402_NETWORK: "eip155:84532",
      }),
    ).toBe(false);
    expect(
      paidMcpSessionSettleEnabled({
        ...secrets,
        X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
        X402_PAID_MCP_SESSION_SETTLE_ENABLED: "true",
        X402_SETTLE_MODE: "cdp",
        X402_NETWORK: "eip155:84532",
      }),
    ).toBe(true);
    // Mainnet without opt-in stays closed even with settle arm + secrets.
    expect(
      paidMcpSessionSettleEnabled({
        ...secrets,
        X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
        X402_PAID_MCP_SESSION_SETTLE_ENABLED: "true",
        X402_SETTLE_MODE: "cdp",
        X402_NETWORK: "eip155:8453",
      }),
    ).toBe(false);
    // Mainnet + MAINNET_OPT_IN + settle arm + secrets opens (Q4 C4).
    expect(
      paidMcpSessionSettleEnabled({
        ...secrets,
        X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
        X402_PAID_MCP_SESSION_SETTLE_ENABLED: "true",
        X402_SETTLE_MODE: "cdp",
        X402_NETWORK: "eip155:8453",
        X402_MAINNET_OPT_IN: "true",
      }),
    ).toBe(true);
  });

  it("keeps product price distinct from diagnostic ping price", () => {
    const resolved = resolveCdpConfig({
      ...secrets,
      X402_SETTLE_MODE: "cdp",
      X402_NETWORK: "eip155:84532",
      X402_PRICE: "$0.02",
      X402_PRODUCT_PRICE: "$0.01",
    });
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.config.price).toBe("$0.02");
      expect(resolved.config.productPrice).toBe("$0.01");
    }
    expect(
      resolveCdpConfig({
        ...secrets,
        X402_SETTLE_MODE: "cdp",
        X402_NETWORK: "eip155:84532",
        X402_PRODUCT_PRICE: "$9",
      }).ok,
    ).toBe(false);
  });
});
