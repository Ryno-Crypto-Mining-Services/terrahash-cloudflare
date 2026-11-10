# Local development

1. Install Node.js `22.23.4` and npm.
2. Run `npm ci` from the repository root.
3. Start `npm run dev`; Wrangler runs locally without Cloudflare login.
4. Request `/healthz` and `/demo.json` on the printed local URL. Try an unknown
   route and unsupported methods; they should remain denied.
5. Optional S4 origin proxy: copy `.dev.vars.example` values into ignored
   `.dev.vars`, set `ORIGIN_BASE_URL` to a loopback Autopilot nexus and
   matching `ORIGIN_AUTH_SECRET`, then POST `/v1/invocations`. Leave
   `ORIGIN_BASE_URL` empty to keep proxy off.
6. Stop with Ctrl-C.

Use the tracked `.dev.vars.example` only as a guide. Keep real local values in
the ignored `.dev.vars` file and never copy them into issues or logs. Wrangler
dry-run builds and Workers tests do not prove remote configuration or account
behavior. See `docs/origin-proxy.md`.

Useful checks are listed in the root README. `npm run check` runs formatting,
lint, typecheck, Workers runtime tests, Wrangler dry run, config, workflow, and
skill validation.
