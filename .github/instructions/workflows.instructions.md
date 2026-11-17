---
applyTo: ".github/workflows/**"
---

Pin third-party Actions to verified full commit SHAs and retain a readable
version comment. CI must remain credential-free and non-deploying. CD must be
manual-only, fail closed by default, verify a restricted deployment branch
policy (protected branches or Selected branches including the default branch —
never unrestricted) before any Cloudflare credential is used, and deploy only
the reviewed Worker configuration. Do not require Environment Required
reviewers (unavailable on Free orgs). Never use `pull_request_target` or
interpolate untrusted event text into shell commands.
