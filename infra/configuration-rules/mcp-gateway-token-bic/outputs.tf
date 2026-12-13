output "ruleset_id" {
  description = "Zone http_config_settings ruleset ID holding the ENG-60 BIC exception."
  value       = cloudflare_ruleset.mcp_gateway_token_bic.id
}

output "rule_expression" {
  description = "Filter expression for the BIC-off rule (host + POST + token path only)."
  value       = local.expression
}

output "rollback_hint" {
  description = "Preferred rollback without touching zone-wide BIC."
  value       = "Delete ruleset ${cloudflare_ruleset.mcp_gateway_token_bic.id} (terraform destroy or API DELETE). Leave zone Browser Integrity Check enabled."
}
