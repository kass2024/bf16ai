# Production audit

The private deployment and the HTTPS setup page are staging milestones. Commercial activation remains gated by the operator's approval.

| Check | Evidence or blocker |
| --- | --- |
| AlmaLinux, Docker, Firewalld, SELinux | AlmaLinux 9.9 booted the newer kernel. Docker CE and Compose started with SELinux integration. Firewalld was active and Linux policy was enforcing after the approved reboot. |
| External reachability | TCP 22, 80 and 443 responded. Sampled Docker, gateway, PostgreSQL, Redis and private Nginx ports were unreachable externally. |
| Public application paths | HTTP redirects to HTTPS. Anonymous calls to /login, /api/setup, /v1/models and /.env returned 404. |
| Authentication and key lifecycle | Private registration, login, new-customer zero quota, role isolation and model key issuance and revocation passed. |
| Email | SMTP, email confirmation and password reset require a verified sender. |
| DeepSeek | Official identifier verified. Authorized upstream credentials and resale terms are pending. Streaming, live usage tracking and charging are pending. |
| Financial workflow | Sandbox receipt intake exists. Customer wallet settlement, automated callbacks, the Daraja sandbox exercise, refunds, provider-cost reconciliation and profit reporting remain pending. |
| Legal and support | Business identity, public policies, refund terms and support contact are pending. |
| SSH | Operator retained existing root SSH access. |
| Release selection | New API v1.0.0-rc.53 is a release candidate. Verify upstream stable release availability and production suitability before launch. |
