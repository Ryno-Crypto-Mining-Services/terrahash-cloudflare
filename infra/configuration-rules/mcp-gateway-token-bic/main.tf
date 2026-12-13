# ENG-60: Configuration Rule that turns Browser Integrity Check off only for
# Keycloak token POSTs on mcp-gateway.rynocrypto.com.
#
# Live state was applied via Cloudflare MCP (2026-12-13). Import before plan:
#   terraform import cloudflare_ruleset.mcp_gateway_token_bic ZONE_ID/RULESET_ID
# Prefer destroy/delete of this ruleset for rollback — do not flip zone-wide BIC.

locals {
  expression = "(http.host eq \"mcp-gateway.rynocrypto.com\" and http.request.method eq \"POST\" and ends_with(http.request.uri.path, \"/protocol/openid-connect/token\"))"
}

resource "cloudflare_ruleset" "mcp_gateway_token_bic" {
  zone_id     = var.zone_id
  name        = "Configuration rules"
  description = "ENG-60: narrowly scoped zone configuration rules (do not broaden)"
  kind        = "zone"
  phase       = "http_config_settings"

  rules = [
    {
      ref         = "92dc0dfe3cad4de591c279c7005d0583"
      description = "ENG-60: disable BIC only for Keycloak token POST on mcp-gateway"
      expression  = local.expression
      action      = "set_config"
      enabled     = true
      action_parameters = {
        bic = false
      }
    }
  ]
}
