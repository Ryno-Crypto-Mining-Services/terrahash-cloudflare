# Autopilot Tunnel + public Worker — PREPARE ONLY

> **PREPARE ONLY.** No Wrangler deploy, DNS create, Tunnel create, or
> `workers_dev` enablement from this document.

Terraform owns Tunnel IaC. Canonical prepare plan (Q5/Q6/E7, hostname slots,
Worker→Tunnel reachability, rollback): see the matching document in
`terrahash-terraform` (`docs/autopilot-tunnel-public-prepare.md`) and the
Project store path used by the launch approval package.

## This repo (edge-gateway) — fail-closed today

| Knob                                                        | Committed value                                        | Until                                |
| ----------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------ |
| `apps/edge-gateway/wrangler.json` env `public-staging` name | `setup-required-public-staging-terrahash-edge-gateway` | Elvis-approved Worker name           |
| `account_id`                                                | `REPLACE_WITH_CLOUDFLARE_ACCOUNT_ID`                   | Elvis account ID                     |
| `ORIGIN_BASE_URL`                                           | `""`                                                   | Tunnel origin hostname verified      |
| `workers_dev`                                               | `false`                                                | Always stay false for public-staging |
| `EDGE_PRINCIPAL_ID`                                         | `public-edge`                                          | S7                                   |
| `MONETIZATION_GATEWAY_MODE`                                 | `allowlisted`                                          | S7 / Path A                          |

Do **not** set `ORIGIN_BASE_URL` to an LB11 public URL. Origin must be the
Cloudflare Tunnel hostname forwarding to ClusterIP
`terrahash-agents-nexus-api.terrahash-agents.svc.cluster.local:8000`.

Admin UI / Keycloak / mcp-gateway management stay Tailscale-only.

## Q5 order

1. Autopilot Worker (`public-staging`) first
2. MCP / A2A host clients
3. BTC Insights **separate** hostname

Exact public FQDNs are founder inputs (zone name `rynocrypto.com` is already
used by Autopilot k3s inventory; do not invent zone/account IDs here).

## Related

- [`controlled-public-origin.md`](./controlled-public-origin.md)
- [`origin-proxy.md`](./origin-proxy.md)
- [`monetization-gateway.md`](./monetization-gateway.md)
- [`service-catalog.md`](./service-catalog.md) (Tunnel/Access still documentation-only)
