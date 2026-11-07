# Security policy

This repository is a local foundation with no live edge integration. Do not
send credentials, private data, or unredacted logs in public issues. No private
security contact has been verified; repository maintainers must establish and
publish an appropriate reporting channel before the service is exposed.

The checked-in Secret Scan workflow is separate from GitHub Secret Scanning
and push protection. It uses TruffleHog with verification disabled to avoid
testing candidate values against provider APIs; findings are reported as
detector/location warnings. Workflow results and scanner behavior still need
review after the workflow is enabled on GitHub.

Report suspected issues through a private channel already authorized for this
repository, if one is available. If no private channel is available, do not
include exploit details, credentials, customer data, account identifiers, or
private code in a public issue; ask a repository owner to establish a secure
contact.

Never use this repository to enable financial actions, mining control,
unapproved network access, or account provisioning.
