# Administrator guide

Use the tunnel in DEPLOYMENT.md to open the FlashAPI login. The application administrator is flashadmin. Retrieve its bootstrap password in a private SSH session from /root/.flashapi-admin.json. The Admin sidebar or /admin route leads to user administration.

Before public registration, configure a verified SMTP sender and prove that email verification, password reset and rate limits work. Keep signup credits at zero unless an approved pricing policy specifies otherwise.

Configure the DeepSeek channel in New API using an authorized upstream account. For the direct DeepSeek API, the documented model identifier is deepseek-flash with base URL https://api.deepseek.com. Confirm the commercial use agreement, effective upstream pricing, context limits and retail prices for the actual account. Set up balance alerts after adding the upstream account.

Reconcile M-Pesa deposits independently against the merchant statement and preserve the operator and evidence reference. Follow PAYMENT_INTEGRATION.md for the current sandbox workflow.

- [DeepSeek models and pricing](https://api-docs.deepseek.com/quick_start/pricing/)
- [New API administration guide](https://docs.newapi.pro/en/docs/guide/feature-guide)
