# x402 opt-in verification runbooks (A–E)

**Do not execute B–E without separate explicit authorization.**  
Local default remains `X402_SETTLE_MODE=stub`.

## A — Local mocked validation (authorized for agents)

```sh
npm ci
npm run test -w @terrahash/x402-gateway
npm run validate:config
npm run typecheck -w @terrahash/x402-gateway
npm run build -w @terrahash/x402-gateway
```

Proves stub deny, fail-closed config, unpaid 402 control flow, and Bazaar schema
consistency. Does **not** prove real CDP settlement.

## B — Approved testnet CDP integration

Requires Elvis: CDP secrets, Sepolia pay-to, `X402_NETWORK=eip155:84532`,
`X402_SETTLE_MODE=cdp`, funded buyer. Then unpaid 402 → paid settle once.

## C — Approved mainnet canary

Requires founder: `X402_MAINNET_OPT_IN=true`, Base USDC wallet, explicit OK.
Single canary only.

## D — Bazaar visibility

After a real settle: CDP `/validate`, discovery list/search/merchant APIs.
Wait for indexing lag.

## E — Retail Coinbase MCP acceptance

Only after Coinbase curated inclusion is observed via
`coinbase_x402_resources` / `coinbase_x402_fetch`.
