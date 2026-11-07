# Infrastructure boundary

This repository currently owns only Worker application configuration. No
account/zone IaC ownership, module, or resource inventory was verified; no
competing Terraform, Pulumi, or Ansible configuration is introduced here.

DNS, custom domains, TLS, WAF, Tunnel, Access, and unused storage/compute
bindings are not configured. Resolve existing ownership with maintainers and
`terrahash-ansible` before adding infrastructure definitions. Any future
examples must be inert, clearly use placeholders, and not create resources when
installed, built, tested, or run in CI.
