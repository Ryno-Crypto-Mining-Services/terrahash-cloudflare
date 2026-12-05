# Handoff: Phase 2 edge-gateway forwarder task list

**Spec only — do not implement in MVP.**  
`apps/edge-gateway` is intentionally unchanged by the registry session MVP
(and remains unchanged by the post-#86 AppSec L1/L2/L3 follow-up — x402 still
forwards directly to the allowlisted registry gateway).

## Target chain

```text
client → x402-gateway (402, verify, settle, Layer B session)
       → (service binding + InternalPaymentContext)
       → edge-gateway (Keycloak clients, header strip, allowlist)
       → registry gateway → backend
```

## Task list (proposed)

1. Accept Workers service-binding requests only with valid
   `InternalPaymentContext` (`slug`, `payer`, `settle_ref`, `session_exp`,
   `aud`, `jti`; short TTL; asymmetric signature; binding names only).
2. Move Keycloak `x402-worker-mcp` / `x402-worker-agent` credentials onto
   edge-gateway; mint Layer A bearer there.
3. Hold registry upstream allowlist (`REGISTRY_GATEWAY_BASE_URL` or successor).
4. Strip caller identity/payment headers; never trust client-forged context.
5. Reject requests lacking valid signed context.
6. Keep `POST /v1/invocations` → nexus-api ownership unchanged.
7. Swap x402 `UpstreamForwarder` implementation only — **no** pricing/session
   / Layer B module changes required.

## Types already defined in x402-gateway

- `UpstreamForwarder` — `src/upstream/types.ts`
- `InternalPaymentContext` — same module (defined, not wired)
