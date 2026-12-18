import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  decodePaymentRequiredAccept,
  validateUnpaidToolsCallAccept,
} from "./lib/x402-gateway-smoke.mjs";

describe("x402 gateway deploy smoke helpers", () => {
  it("decodes PAYMENT-REQUIRED accepts and validates amount/network/payTo", () => {
    const payload = Buffer.from(
      JSON.stringify({
        accepts: [
          {
            amount: "5000",
            network: "eip155:8453",
            payTo: "0x01c212d62800Dcf8aF19f5E8b5b62C59096b22C6",
          },
        ],
      }),
      "utf8",
    ).toString("base64");
    const accept = decodePaymentRequiredAccept(payload);
    assert.deepEqual(validateUnpaidToolsCallAccept(accept), []);
  });

  it("rejects wrong amount or payTo suffix (case-insensitive)", () => {
    const payload = Buffer.from(
      JSON.stringify({
        accepts: [
          {
            amount: "10000",
            network: "eip155:8453",
            payTo: "0xdeadbeef",
          },
        ],
      }),
      "utf8",
    ).toString("base64");
    const errors = validateUnpaidToolsCallAccept(
      decodePaymentRequiredAccept(payload),
    );
    assert.ok(errors.some((error) => error.includes("amount")));
    assert.ok(errors.some((error) => error.includes("payTo")));
  });
});
