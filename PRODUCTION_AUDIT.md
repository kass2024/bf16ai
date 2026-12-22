# Production audit

The private deployment and the HTTPS setup page are staging milestones. Commercial activation remains gated by the operator's approval.

| Check | Evidence or blocker |
| --- | --- |
| AlmaLinux, Docker, Firewalld, SELinux | AlmaLinux 9.9 booted the newer kernel. Docker CE and Compose started with SELinux integration. Firewalld was active and Linux policy was enforcing after the approved reboot. |
| External reachability | TCP 22, 80 and 443 responded. Sampled Docker, gateway, PostgreSQL, Redis and private Nginx ports were unreachable externally. |
| Public application paths | Nginx serves the product site, pricing, API docs, status and support over HTTPS. The preview vhost also serves the unified `/login` and `/register` page, proxies `/flashapi/` to the operations service and the gateway account endpoints under `/api/user/`, so the customer and administrator consoles are usable over HTTPS in the testing deployment. The reviewed commercial vhost still keeps the operations console, provider, finance, commercial and settlement controls behind the private tunnel and gates customer routes with the commercial switch. |
| Authentication and key lifecycle | Private registration, login, new-customer zero quota, role isolation and model key issuance and revocation passed. |
| Email | SMTP, email confirmation and password reset require a verified sender. |
| DeepSeek | The operator has an active standard API account. Private use and commercial permission are tracked separately. The local provider verifies streaming, wallet deductions, and usage without charges. A real DeepSeek test needs a privately entered key, available account credit, and explicit spend approval. |
| Financial workflow | Four concurrent simulated settlements produced one native wallet credit. Both fixture chat requests deducted exactly 48 quota points and reported usage. Production requires verified Stripe test-mode checkout and webhook flows, an approved live card test, reconciled refunds, provider invoice reconciliation, and operator approval. |
| Legal and support | Business identity, public policies, refund terms and support contact are pending. |
| SSH | Operator retained existing root SSH access. |
| Release selection | New API v1.0.0-rc.53 is a release candidate. Verify upstream stable release availability and production suitability before launch. |
| Renewal and recovery | Let's Encrypt renewal dry run passed. The daily systemd unit created a checked PostgreSQL dump and restored 38 public tables and three test and administrator users to a scratch database. Docker restart recovered all containers and preserved those records. A full post-deployment host reboot was not performed. |
| Receipt integrity | Eight concurrent attempts with one synthetic receipt produced one test deposit. A conflicting customer and duplicate checkout ID were rejected. The deployment database contains zero deposit records. |
| Capacity | The four-worker local status/site run completed 40 requests. Production inference throughput and upstream limits remain unmeasured. |
| Testing-mode guards | External requests to ports 3000, 5432, 6379, 8008 and 8010 could not connect. Testing mode refused commercial activation. The provider double verified that unapproved calls opened no connection, and a one-call approval was consumed once under concurrency. |
| Card checkout | A local Stripe double verified USD checkout creation, signed webhook rejection and acceptance, single wallet credit on replay, status-refresh fallback and expired-session handling. Live Stripe processing requires separately approved production keys and verification. |
