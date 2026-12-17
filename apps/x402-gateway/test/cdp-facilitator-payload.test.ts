import { describe, expect, it } from "vitest";
import type { PaymentPayload } from "@x402/core/types";
import {
  FACILITATOR_RESOURCE_DESCRIPTION_MAX_CHARS,
  paymentPayloadForCdpFacilitator,
} from "../src/cdp-facilitator-payload";
import { paidMcpBareHttpServerDescription } from "../src/discovery";

function payload(description: string): PaymentPayload {
  return {
    x402Version: 2,
    resource: {
      url: "https://x402.rynocrypto.com/v1/paid/mcp/btc-insights",
      description,
      mimeType: "application/json",
    },
    accepted: {
      scheme: "exact",
      network: "eip155:8453",
      amount: "10000",
      payTo: "0x0000000000000000000000000000000000000001",
      maxTimeoutSeconds: 300,
    },
    payload: {
      signature: "0xsig",
      authorization: { from: "0x0000000000000000000000000000000000000001" },
    },
  } as unknown as PaymentPayload;
}

describe("paymentPayloadForCdpFacilitator", () => {
  it("leaves a description inside the CDP cap untouched", () => {
    const original = payload(
      "a".repeat(FACILITATOR_RESOURCE_DESCRIPTION_MAX_CHARS),
    );
    expect(paymentPayloadForCdpFacilitator(original)).toBe(original);
  });

  it("caps the bare-URL catalog description and keeps the caller's copy", () => {
    const full = paidMcpBareHttpServerDescription();
    expect(full.length).toBeGreaterThan(
      FACILITATOR_RESOURCE_DESCRIPTION_MAX_CHARS,
    );
    const original = payload(full);
    const forwarded = paymentPayloadForCdpFacilitator(original);
    expect(original.resource?.description).toBe(full);
    expect(forwarded.resource?.description?.length).toBe(
      FACILITATOR_RESOURCE_DESCRIPTION_MAX_CHARS,
    );
    expect(full.startsWith(String(forwarded.resource?.description))).toBe(true);
    expect(forwarded.resource?.url).toBe(original.resource?.url);
    expect(forwarded.payload).toBe(original.payload);
  });
});
