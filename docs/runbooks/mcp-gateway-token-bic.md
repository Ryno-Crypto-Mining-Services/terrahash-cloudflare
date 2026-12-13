# Runbook — mcp-gateway Keycloak token BIC exception (ENG-60)

## What this is

A **zone Configuration Rule** on `rynocrypto.com` that sets
`action=set_config` / `bic=false` only when:

- host is `mcp-gateway.rynocrypto.com`
- method is `POST`
- path ends with `/protocol/openid-connect/token`

Zone-level Browser Integrity Check stays **on** for all other traffic.

## Live identifiers

| Field         | Value                                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Zone          | `rynocrypto.com` (`3e37525faa29709ca15b87f739c881cb`)                                                                                                  |
| Phase         | `http_config_settings`                                                                                                                                 |
| Ruleset ID    | `38c470dc1c1b4ce197ff655aac7e313d`                                                                                                                     |
| Rule ID / ref | `92dc0dfe3cad4de591c279c7005d0583`                                                                                                                     |
| Expression    | `(http.host eq "mcp-gateway.rynocrypto.com" and http.request.method eq "POST" and ends_with(http.request.uri.path, "/protocol/openid-connect/token"))` |
| Action        | `set_config` with `{ "bic": false }` only                                                                                                              |

Source of truth in git:
[`infra/configuration-rules/mcp-gateway-token-bic/desired-state.json`](../../infra/configuration-rules/mcp-gateway-token-bic/desired-state.json).

## Safe probe (no secrets)

```bash
python3 - <<'PY'
import urllib.request, urllib.error
url = "https://mcp-gateway.rynocrypto.com/realms/mcp-gateway/protocol/openid-connect/token"
data = b"grant_type=client_credentials&client_id=bic-probe-invalid&client_secret=invalid"
req = urllib.request.Request(
    url, data=data, method="POST",
    headers={"Content-Type": "application/x-www-form-urlencoded",
             "User-Agent": "Python-urllib/3.12"},
)
try:
    urllib.request.urlopen(req, timeout=30)
except urllib.error.HTTPError as e:
    print({"status": e.code, "cf_ray": e.headers.get("cf-ray"),
           "server": e.headers.get("server")})
PY
```

Expect after the exception: **not** `403` / body `error code: 1010`. A Keycloak
`401` / `invalid_client` (or `400` missing params) means the edge reached origin.
Record status + `cf-ray` only — never paste tokens or secrets.

## Rollback

Preferred (narrow):

1. Dashboard → Rules → Configuration Rules → delete the ENG-60 rule / ruleset, **or**
2. API: `DELETE /zones/3e37525faa29709ca15b87f739c881cb/rulesets/38c470dc1c1b4ce197ff655aac7e313d`, **or**
3. After Terraform import: `terraform -chdir=infra/configuration-rules/mcp-gateway-token-bic destroy`

Do **not** toggle zone-wide Browser Integrity Check off/on as a rollback for this
exception. Do not widen the expression while “fixing.”

## Terraform import (optional drift control)

```bash
cd infra/configuration-rules/mcp-gateway-token-bic
cp terraform.tfvars.example terraform.tfvars   # ignored locally
# CLOUDFLARE_API_TOKEN with Zone Config Rules Edit
terraform init
# Commit the generated .terraform.lock.hcl with the module (not gitignored).
terraform import cloudflare_ruleset.mcp_gateway_token_bic \
  zones/3e37525faa29709ca15b87f739c881cb/38c470dc1c1b4ce197ff655aac7e313d
terraform plan
```

CI does **not** apply Cloudflare changes. `npm run validate:configuration-rules`
checks the desired-state against **fixed** approved host/method/path/BIC keys
(not values the file invents for itself).
