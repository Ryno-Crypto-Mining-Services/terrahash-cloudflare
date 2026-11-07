# Rollback and recovery

No deployment or version history exists for this foundation, and no executable
rollback workflow is provided. For an approved Worker deployment, use the
version rollback mechanism supported by the pinned Wrangler release and review
the current official reference before acting:
https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/.

An application Worker rollback does not revert data in R2, KV, D1, Durable
Objects, queues, external backends, DNS, Access, or other state. This scaffold
does not configure those services. Do not invent a version ID or treat Worker
rollback as data recovery. Have the service owner determine a state recovery
plan before enabling any stateful integration.
