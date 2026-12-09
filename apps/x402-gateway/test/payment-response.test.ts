import { decodePaymentResponseHeader } from "@x402/core/http";
import { describe, expect, it } from "vitest";
import {
  encodePaymentResponseFromSettleRef,
  payerAddressForSettleResponse,
  PAYMENT_RESPONSE_HEADER,
} from "../src/payment-response";

const TX = "0xe1223154deb8e54ef33d36b6ea231095e5ac6d64a97e152d0ede56b56039a6a0";
const PAYER = "0x28dB083a37977600F07c81EBa1880Bb39694EA06";

describe("payment-response", () => {
  it("encodes PAYMENT-RESPONSE from tx:{hash} settle_ref", () => {
    const encoded = encodePaymentResponseFromSettleRef({
      settleRef: `tx:${TX}`,
      network: "eip155:84532",
      payer: `eip155:84532:${PAYER}`,
    });
    expect(encoded).toBeTruthy();
    const decoded = decodePaymentResponseHeader(encoded!);
    expect(decoded).toEqual({
      success: true,
      transaction: TX.toLowerCase(),
      network: "eip155:84532",
      payer: PAYER,
    });
    expect(PAYMENT_RESPONSE_HEADER).toBe("PAYMENT-RESPONSE");
  });

  it("refuses to invent when settle_ref is malformed", () => {
    expect(
      encodePaymentResponseFromSettleRef({
        settleRef: "grant:1",
        network: "eip155:84532",
      }),
    ).toBeNull();
    expect(
      encodePaymentResponseFromSettleRef({
        settleRef: "tx:0xdead",
        network: "eip155:84532",
      }),
    ).toBeNull();
    expect(
      encodePaymentResponseFromSettleRef({
        settleRef: `tx:${TX}`,
        network: "   ",
      }),
    ).toBeNull();
  });

  it("extracts bare payer address from CAIP-10", () => {
    expect(payerAddressForSettleResponse(`eip155:84532:${PAYER}`)).toBe(PAYER);
    expect(payerAddressForSettleResponse(PAYER)).toBe(PAYER);
    expect(payerAddressForSettleResponse("not-an-address")).toBeUndefined();
  });
});
