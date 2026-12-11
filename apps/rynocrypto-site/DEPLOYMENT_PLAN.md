# Deployment and recovery plan

Status: proposal only. No live deployment, login, DNS/route change, Cloudflare resource/secret creation, push or PR has run. Local builds and `deploy --dry-run` have run. No deployment approval is inferred from the redesign or generation approval.

## First deployment: isolated workers.dev review

Working directory: `/home/elvis/projects/terrahash-cloudflare/apps/rynocrypto-site`.

Proposed exact upload command, only after the preconditions below and explicit approval:

```sh
node ../../scripts/wrangler.mjs deploy --config wrangler.json --name rynocrypto-site-review-20261211 --strict --message facility-review-20261211
```

This creates or updates the named review Worker and its static assets. It does not target `rynocrypto-site`. `workers_dev` is already true; no routes or account ID are declared in the config. Existing `worker.js` is reused; no second Worker implementation is proposed. The only binding is the existing static `ASSETS` binding. No D1, KV, rate-limit binding, Turnstile key or mail resource is included. Production-host submissions remain disabled in code.

Preconditions, before requesting execution approval:

1. Resolve the actual account through the established environment/token path, verify membership and least-privilege scope, and show the account identity without credentials. Do not run login.
2. Check whether the review Worker name exists and who owns it. Do not overwrite an unrelated Worker. Check current billing/limits; do not assume a free deployment or zero request cost.
3. Freeze the reviewed source/assets, rerun checks, capture a digest and any existing review deployment/version. Verify that config still contains no routes, domains, provisioning resources, observability or secret-file upload.
4. Ask Elvis to approve the exact account, command and Worker target above. Normal Cloudflare usage charges need acknowledgement; no additional Kie generation is proposed.

After approval and upload, read back the exact version/deployment and returned workers.dev URL. Record UTC timestamps. GET all seven site routes, real 404, slash redirects, CSP/headers, source prompt digest, all social/mailto links, form/config/submit disabled state, reduced-motion network behavior and browser console. Capture desktop/phone screenshots. A returned URL is deployed, not yet verified. This review URL is public unless separately approved access controls are configured.

Review rollback: preserve any prior review version before upload. Roll back to that verified ID only under the approved recovery scope. If this is a newly created review Worker, there is no prior version; disable/delete only with separate explicit approval. No production route restoration should be necessary because no production routes are touched.

## Production, separately gated after review

The production target is `rynocrypto-site`; apex/www route ownership is API-managed and must not be added to Wrangler. Leave `compare.rynocrypto.com`, API, gateway and seo-geo routes untouched.

Before proposing production execution, record the current production deployment, its exact version/traffic allocation, script settings, both relevant route IDs and script associations, and cache behavior. Those remote IDs are UNKNOWN today; no recoverability claim is made without capturing them. Preserve the current source/build and routes as the rollback baseline. Reconcile dashboard variables/config first.

Proposed production command after a separate exact-target approval:

```sh
node ../../scripts/wrangler.mjs deploy --config wrangler.json --strict --message facility-production-approved
```

Do not run this before workers.dev acceptance. Do not enable collection as part of the site deployment. Any route/cache API action requires its own shown target and approval. If routes need no change, leave them unchanged.

Recovery command shape, after the prior stable version ID is actually recorded:

```sh
node ../../scripts/wrangler.mjs rollback <recorded-stable-version-id> --config wrangler.json --name rynocrypto-site
```

The placeholder is not an executable/approved command. Confirm installed rollback help and limitations at that time. If prior traffic was split, restore the recorded allocation rather than inventing a single stable version. If any route association was changed under separate approval, restore its recorded prior script on the same route ID. Resource data is not restored by code rollback. No beta storage exists in this deliverable.

Verify restoration with fresh apex/www GETs and browser copy markers, redirects, CSP, disabled beta behavior and timestamps, not an exit code or cached page alone. Keep deployment and verified-live status separate.
