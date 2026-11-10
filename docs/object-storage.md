# Object storage — Cloudflare R2 default

Autopilot product object storage defaults to **Cloudflare R2**, not Amazon S3.
Clients may still use the S3-compatible API that R2 exposes.

## Scope in this repository

| Surface                                  | Status                                                                            |
| ---------------------------------------- | --------------------------------------------------------------------------------- |
| Edge Worker R2 binding                   | **Not enabled** — no `[[r2_buckets]]` in `apps/edge-gateway`                      |
| Product default (docs / future bindings) | **R2**                                                                            |
| Amazon S3                                | Opt-in fallback only; not provisioned here                                        |
| IaC bucket for agent artifacts           | Owned by `terrahash-terraform` `modules/cloudflare-edge` (`cloudflare_r2_bucket`) |

## When a Worker needs objects

1. Prefer a Workers **R2 binding** for in-Worker read/write.
2. For non-Worker Autopilot services (Hetzner / Kubernetes), use the R2
   **S3-compatible endpoint**
   `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` with a bucket-scoped
   token stored in secrets — never in git or Wrangler committed vars.
3. Do not introduce AWS IRSA or Amazon bucket defaults in this edge repo.

## Migration note

Older Autopilot language said “S3/R2 or equivalent.” That referred to the
S3 API class. The current product default is R2; keep any AWS path as an
explicit override in application or Helm values, not as the documented
baseline.

## Related

- `docs/service-catalog.md` (R2 row)
- `terrahash-autopilot` `docs/operations/object-storage.md`
- Cloudflare R2 S3 API:
  https://developers.cloudflare.com/r2/api/s3/api/
