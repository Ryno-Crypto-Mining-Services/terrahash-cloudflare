# Copilot and agent setup

## Repository artifacts

- Read root `AGENTS.md` first; it is the operating guide and safe manual
  fallback.
- `.github/copilot-instructions.md` provides concise repository guidance.
- `.github/instructions/*.instructions.md` use documented YAML frontmatter with
  `applyTo` patterns for applicable paths.
- `.github/prompts/*.prompt.md` are reusable task prompts. Prompt-file support
  varies by IDE/client and is not universal; they are not automatically
  applied.
- `.agents/skills/<name>/SKILL.md` is the canonical checked-in skill location
  supported for repository project skills by GitHub Copilot's documented
  Agent Skills feature. Skills are reference material and do not authorize
  account operations or product/runtime behavior.

Copilot customization support varies across GitHub.com, the Copilot CLI,
VS Code, and other IDEs. Consult
https://docs.github.com/en/copilot/reference/customization-cheat-sheet for the
current client matrix. When automatic loading is unavailable, manually read
`AGENTS.md`, then the applicable path-specific instructions and
`.agents/skills/*/SKILL.md`.

The custom agent profile at
`.github/agents/cloudflare-platform.agent.md` uses the documented `.agent.md`
format and supported `read`, `search`, `edit`, and `execute` tool aliases.
Whether profiles are discovered depends on the client and enabled Copilot
features; this file does not configure repository settings. The manual fallback
above remains authoritative. No global agent configuration, MCP credentials,
hooks, or home-directory changes are created.

## Optional Copilot setup workflow

`.github/workflows/copilot-setup-steps.yml` is omitted. Although GitHub
documents that exact path and the `copilot-setup-steps` job name, the repository
has no existing environment setup requirement that justifies a second `npm ci`
path. Ordinary CI already installs from the committed lockfile; manual
`npm ci` is documented. If maintainers later add private dependencies or a
required tool, reconsider the setup workflow and pin its actions.
