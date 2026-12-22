# FlashAPI operating requirements

- The operator has an active standard DeepSeek API account. Use standard API credentials for permitted private technical testing. Commercial resale clarification is a condition of commercial activation. Development, deployment and private testing proceed independently.
- The AlmaLinux 9 stack uses Docker Compose, Nginx, enforcing SELinux, Firewalld, PostgreSQL and Redis. Serve the public website and keep operational controls private.
- Use New API for customer and administrator accounts, model API keys, usage logs, token quota and the native prepaid wallet. Keep the provider's credential separate from FlashAPI-issued keys.
- The private administrator interface manages multiple OpenAI-compatible providers, provider base URLs, model identifiers, wholesale and retail prices, projected margins, and upstream approval limits. Store upstream keys encrypted and keep them out of browser responses and logs.
- The product is a global SaaS billed in USD, with Stripe card checkout for customers worldwide. Testing mode uses private accounts, simulated payment records, and a deterministic local upstream by default. Billable upstream access requires an explicit, bounded operator approval. No live payment transactions are permitted in testing mode.
- Commercial mode uses a fresh, separate wallet database and requires an administrator's recorded commercial permission, readiness checks and launch approval. Provider connectivity and commercial permission are tracked separately. Live financial activity must have operator authorization.
- Verify customer signup, keys and revocation, streaming, insufficient funds, quota deductions, payment replay protection, reconciliations and refund handling before enabling paid access.
