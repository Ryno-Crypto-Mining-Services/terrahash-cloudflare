# GitHub Actions ↔ Bitwarden Secrets Manager

Follows the official [Bitwarden GitHub Actions
integration](https://bitwarden.com/help/github-actions-integration/).

## Auth

| GitHub Actions secret  | Role                                                           |
| ---------------------- | -------------------------------------------------------------- |
| `HCP_BWS_ACCESS_TOKEN` | Org-standard BWS machine-account access token (preferred name) |

Store that token under **Settings → Secrets and variables → Actions** (org or
repo). The workflow maps it into `bitwarden/sm-action` as `access_token`.

Do **not** put application API tokens in long-lived GitHub secrets once BWS is
populated — fetch them at job time.

## Project

Deploy credentials live in BWS project **terrahash-prod**
(`f40f087d-095e-42b4-84f4-b4f3014a695b`).

| BWS key                    | Secret ID                              | Injected env           | Workflow                       |
| -------------------------- | -------------------------------------- | ---------------------- | ------------------------------ |
| `GHA_CLOUDFLARE_API_TOKEN` | `5f7f8ace-6c05-477e-b631-b502013e1d02` | `CLOUDFLARE_API_TOKEN` | `.github/workflows/deploy.yml` |

## Migration

`deploy.yml` still accepts the legacy GitHub **environment** secret
`CLOUDFLARE_API_TOKEN` when `HCP_BWS_ACCESS_TOKEN` is unset or the BWS inject
is empty. After Elvis sets the real Workers-scoped token in BWS and confirms
deploys, remove the environment secret.

## Action pin

This repository requires full commit SHAs for `uses:`. Current pin:

`bitwarden/sm-action@14f92f1d294ae3c2b6a3845d389cd2c318b0dfd8` (# v2.2.0)

## Exclusion

Do not use or write to BWS project `eea77f2b-07dc-4e59-b696-b4f9004506aa`
(terrahash-operator / Hermes).
