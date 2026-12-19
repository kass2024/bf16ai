# FlashAPI architecture

Nginx serves the public product site, status, support and API documentation on HTTPS. It keeps account and relay routes private at port 8008 in testing mode. The public commercial vhost consults the administrator-controlled launch gate. Port 80 continues to serve certificate challenges and redirect public HTTP traffic to HTTPS.

New API provides accounts, customer-issued model keys, the prepaid wallet, model pricing and usage logging. PostgreSQL stores gateway data, provider configuration, audit history and M-Pesa orders. Redis caches New API operational data. PostgreSQL, Redis and the native gateway use the internal data network. A TCP-only sidecar forwards the host's loopback gateway port to New API. The operations container reaches external providers through its own network. Its administration and payment UI is forwarded privately by Nginx.

The operations service validates administrator and customer roles through New API and uses a restricted PostgreSQL login. Its customer console presents the native wallet balance, payment orders, gateway API key lifecycle, published retail prices, and usage derived from gateway billing logs joined with recorded upstream token counts. The public pricing page reads only published retail rates. The provider relay decrypts keys only for authorized calls, pins outgoing connections to validated public addresses, limits text chat, and consumes a short-lived request allowance before attempting a real upstream call. It records usage and estimated provider costs. The deterministic local provider needs no external service or funds.

The FlashAPI payment order ledger references a native prepaid top-up. The existing gateway applies the wallet credit and records customer usage. Verified settlement protects against conflicting merchant receipts and replay after a timeout between native credit and local finalization.

Testing and commercial data are separated by Compose project. Switching a test database into commercial mode is rejected. An operator records provider permission and explicitly opens the commercial gate on the separately provisioned database.
