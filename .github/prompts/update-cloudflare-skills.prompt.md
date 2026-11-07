# Review or update vendored Cloudflare skills

Read `AGENTS.md`, `third-party/skills-evaluation.md`, and
`third-party/skills.lock.json`. Identify the exact upstream repository, full
commit SHA, source paths, license/notice, and review date before downloading.
Stage candidate files in a temporary location outside `.agents/skills`; inspect
all instructions, scripts, assets, and local links for unsafe execution,
exfiltration, credentials, deployment, hidden hooks, and policy overrides.

Do not install from an unpinned source, execute bundled scripts, update skills
automatically, modify home-directory configuration, or activate changed content
silently. Copy only reviewed necessary files, preserve licensing, calculate
hashes, update the evaluation/lock record, and show the diff.

Acceptance: `npm run skills:check` passes and the installed skill works from a
fresh checkout without upstream access. Report candidates selected/rejected,
provenance, limitations, and skipped evidence. No account action is authorized.
