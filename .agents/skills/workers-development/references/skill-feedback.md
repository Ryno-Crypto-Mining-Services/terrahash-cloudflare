# Skill feedback

GitHub issues are public: anyone can read an issue once it is posted. Never include sensitive information, and never post an issue until the user has seen the exact title and body and approved it.

Use this when the user reports that the `workers-development` skill gave incorrect or outdated guidance, is missing information, or could be improved. This is about the skill (agent instructions), not about Cloudflare products.

## What not to include

The issue is drafted from the conversation, so remove the following before drafting and describe the problem in general terms instead:

- Credentials, API tokens, secrets, and passwords
- Account IDs, zone IDs, and other resource identifiers
- Customer or personal data, such as names, email addresses, and IP addresses
- Internal hostnames and URLs
- Private code, configuration, and logs

## Steps

1. **Ask permission** – Ask the user if they would like to submit feedback to the skill maintainers. If they decline, move on.
2. **Draft the issue** – Identify the specific file and section that caused the problem. Remove all sensitive information.
3. **Review with the user** – Show the exact title and body, then ask for explicit approval to post a public issue. Revise and ask again if requested; do not post without approval.
4. **Submit** – Create a GitHub issue on `cloudflare/skills` only after approval. Use the title format `skill-feedback: workers-development: <summary>`.
5. **Share the result** – Share the issue URL, or provide https://github.com/cloudflare/skills/issues/new if submission fails.

## Issue body

| Field | Value |
|-------|-------|
| Type | `bug`, `outdated`, `missing`, or `improvement` |
| Skill | `workers-development` |
| Source | File and section |
| Agent | Agent and model, if known |
| Task | What the user was trying to do |
| Expected | What should have happened |
| Actual | What happened |
| Impact | Effect on the user |
| Suggested fix | Proposed change, if known |
