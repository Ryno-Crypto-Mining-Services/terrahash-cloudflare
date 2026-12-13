variable "zone_id" {
  type        = string
  description = "Cloudflare zone ID for rynocrypto.com."

  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.zone_id))
    error_message = "zone_id must be a 32-char hex Cloudflare zone ID."
  }
}
