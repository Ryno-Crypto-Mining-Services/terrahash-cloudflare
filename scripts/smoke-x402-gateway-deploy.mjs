/**
 * Post-deploy unpaid smoke for terrahash-x402-gateway-production.
 * Never pays, signs, or calls facilitator /validate.
 */
import {
  DEFAULT_X402_GATEWAY_BASE,
  SMOKE_USER_AGENT,
  decodePaymentRequiredAccept,
  readPaymentRequiredHeader,
  validateUnpaidToolsCallAccept,
} from "./lib/x402-gateway-smoke.mjs";

const base = (
  process.env.X402_GATEWAY_BASE || DEFAULT_X402_GATEWAY_BASE
).replace(/\/$/, "");
const mcpUrl = `${base}/v1/paid/mcp/btc-insights`;

const health = await fetch(`${base}/healthz`, {
  method: "GET",
  headers: { "User-Agent": SMOKE_USER_AGENT },
  redirect: "manual",
  signal: AbortSignal.timeout(15_000),
});
if (health.status !== 200) {
  throw new Error(`healthz expected 200, got ${health.status}`);
}
console.log("healthz ok (200)");

const unpaid = await fetch(mcpUrl, {
  method: "POST",
  headers: {
    "User-Agent": SMOKE_USER_AGENT,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "get_pool_hashrate",
      arguments: { currency_type: "BTC" },
    },
  }),
  redirect: "manual",
  signal: AbortSignal.timeout(20_000),
});

if (unpaid.status !== 402) {
  throw new Error(`unpaid tools/call expected 402, got ${unpaid.status}`);
}

const paymentHeader = readPaymentRequiredHeader(unpaid.headers);
const accept = decodePaymentRequiredAccept(paymentHeader ?? undefined);
const errors = validateUnpaidToolsCallAccept(accept);
if (errors.length) {
  throw new Error(
    `unpaid tools/call 402 payload invalid: ${errors.join("; ")}`,
  );
}

console.log(
  `unpaid tools/call ok (402; amount=${accept?.amount}; network=${accept?.network}; payTo=…${(accept?.payTo ?? "").slice(-4)})`,
);
