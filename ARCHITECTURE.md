# Architecture

Nginx serves the HTTPS setup page and certificate challenges from host directories under /var/www. It listens on 127.0.0.1:8008 for the private website and proxies its dashboard and relay routes to New API on 127.0.0.1:3000. Nginx disables relay buffering and caps current and incoming relay requests. The host uses the documented httpd_can_network_connect SELinux boolean so Nginx can reach the loopback gateway. The setting applies to all processes in the httpd_t domain.

New API uses a separate external-capable Docker network for approved upstream calls and an internal Docker network for PostgreSQL and Redis. PostgreSQL is the source of truth for user, quota and application records. Redis is an authenticated, memory-limited cache. Neither database publishes a host port. Docker uses its SELinux integration and named volumes.

New API supplies customer and administrator authentication, dashboards, tokens, model channels and usage logs. The payments migration creates a separate PostgreSQL schema for verified receipts and deposit totals. The sandbox CLI calls Safaricom's sandbox, and the receipt ledger currently records deposits without issuing gateway credit.

The latest published upstream New API release examined for deployment was v1.0.0-rc.53. The deployed image is pinned to its registry digest. Review the release and license obligations before commercial use.

- [New API upstream release](https://github.com/QuantumNous/new-api/releases/tag/v1.0.0-rc.53)
- [New API feature guide](https://docs.newapi.pro/en/docs/guide/feature-guide)
