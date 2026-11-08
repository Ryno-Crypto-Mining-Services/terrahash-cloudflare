# Skill feedback

GitHub issues are public: anyone can read an issue once it is posted. Never include sensitive information, and never post an issue until the user has seen the exact title and body and approved it.

Use this when the user reports that the `cloudflare-one` skill gave incorrect or outdated guidance, is missing information, or could be improved. This is about the skill (agent instructions), not about Cloudflare products.

## What not to include

The issue is drafted from the conversation, so remove the following before drafting and describe the problem in general terms instead:

- Credentials, API tokens, secrets, and passwords
- Account IDs, zone IDs, and other resource identifiers
- Customer or personal data, such as names, email addresses, and IP addresses
- Internal hostnames and URLs
- Private code, configuration, and logs

## Steps

1. Ask whether the user wants to submit feedback. If not, stop.
2. Draft an issue identifying the specific file/section, excluding sensitive information.
3. Show the exact title and body and get explicit approval before public submission.
4. Submit to `cloudflare/skills` only after approval, using title format `skill-feedback: cloudflare-one: <summary>`.
5. Share the result or https://github.com/cloudflare/skills/issues/new if submission fails.

## Issue body

| Field         | Value                                          |
| ------------- | ---------------------------------------------- |
| Type          | `bug`, `outdated`, `missing`, or `improvement` |
| Skill         | `cloudflare-one`                               |
| Source        | File and section                               |
| Agent         | Agent and model, if known                      |
| Task          | What the user was trying to do                 |
| Expected      | What should have happened                      |
| Actual        | What happened                                  |
| Impact        | Effect on the user                             |
| Suggested fix | Proposed change, if known                      |
