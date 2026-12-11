# Source conflicts and verification limits

Plugin source: 6adff2eb09bef6488f9024385382970a664aab35. Reviewed 2026-12-11 UTC.

1. Autopilot URL: README Agent prompt requires loopback only (127.0.0.1, ::1, or localhost). docs/endpoints.md allows loopback/private; docs/hosts.md also gives an operator-private Tailscale MagicDNS pattern. Proposed site follows the explicit user requirement and quotes README loopback rule; broader docs are not silently translated into supported client configuration. Needs upstream clarification, not a site-invented hostname.
2. Allowlist scope: README includes network_market_brief and additional BTC Insights tools. docs/protocol-pins.md lists only estimate_mining_profitability for Autopilot at its older evidence SHA and a smaller BTC tool subset. Keep protocol evidence scope distinct from current README client allowlist; do not imply the mirror enumerates the current complete allowlist.
3. Python: README Validate locally says >=3.12; docs do not independently specify a Python minimum. plugins/terrahash-autopilot/pyproject.toml at the same commit confirms requires-python >=3.12. Not a conflicting minimum, but docs-only confirmation is unavailable.
4. Host labels: hosts.md calls Hermes 'Docs + example config'; README calls Hermes, ChatGPT, Grok and OpenClaw docs-only. Display original host support descriptions and user-requested 'docs-only notes' qualifier, not a tested installation badge.

Non-plugin conflicts:

- Current skill assets reference old generation prices: 28 credits/still and 160/clip. Current Kie pages fetched 2026-12-11 list 14 credits/2K still, 88/5s Kling Pro. Budget uses current direct pricing, not search snippets (50.5 is Standard).
- At current published $0.005/credit, $4 equals 800 credits, not approximately 1000. Dollar cap governs; 80% stop is $3.20 / 640 credits.
- Upstream kie.mjs sends tail_image_url for Kling 2.1 Pro, but fetched current API example does not document it. Do not treat that flag as proof of end-frame support. Verify schema before any constrained hero-generation call or use local repeating-geometry method. Never edit shared engine.

No Autopilot tool prices supplied beyond 'Not published'. No service calls performed.
