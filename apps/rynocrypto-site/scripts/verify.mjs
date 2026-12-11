import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { homedir } from "node:os";
const scratch = process.env.TMPDIR || join(homedir(), ".hermes/cache/scratch");
const result = spawnSync(
  process.execPath,
  [
    "../../scripts/wrangler.mjs",
    "deploy",
    "--dry-run",
    "--config",
    "wrangler.json",
    "--outdir",
    join(scratch, "rynocrypto-site-build"),
  ],
  { stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } },
);
if (result.error) throw result.error;
process.exit(result.status ?? 1);
