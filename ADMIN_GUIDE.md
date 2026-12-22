# Administrator guide

The application administrator is `flashadmin` with the recorded email `info@bf16.tech`. Use the local SSH tunnel from [Deployment](DEPLOYMENT.md), then open `http://localhost:8008/admin`. The unified sign-in page opens; sign in with your FlashAPI administrator account (email or username and password) and the same page detects the administrator role and opens the operations console. If the account requires an additional verification step, sign in through the native dashboard and use a console access token that can view your account and perform the requested administration. Keep both credentials private.

The operations console is an app shell with sidebar views: **Overview** (published models, approved requests, pending orders, seven-day activity and recent orders), **Models & providers**, **Authorizations**, **Payments**, **Commercial** and **Finance**. The finance view embeds the full [financial management](FINANCE_GUIDE.md) report, rate revisions, FX, calendar, expenses and reconciliation. The sidebar also links to the native gateway dashboard and users page.

## Configure bf16.ai uncensored models

In **Models & providers**, use the **bf16.ai account (uncensored models)** panel to connect the separate bf16.ai inference account. Enter the API base URL `https://api.bf16.ai/v1`, paste a server-side `sk-bf16-v1-…` key created at `https://bf16.ai/dashboard/keys`, choose the resale markup percentage, and select whether to request settled USD costs with `X-BF16-Include-Cost` and whether to sync only models with `bf16.commercial_resale_permitted=true`. The key is encrypted at rest and never returned to the browser; a blank key field keeps the stored key.

Use **Sync models from bf16.ai** to read the live `GET /v1/models` catalog, create or update bf16 routes, apply the selected markup into versioned finance revisions, and record the catalog resale clearance reference. Models without fixed per-token pricing (smart router aliases) and models not permitted for resale are skipped. Use **Check balance & concurrency** or the scheduled balance timer to read `GET /v1/me` (`available_usd`, `reserved_usd`, tier and concurrency) and populate finance balance alerts. bf16 routes hash client-supplied `user` or `user_id` values into the standard `user` field and support streaming, parallel tools, vision, JSON schema output and the `off` reasoning effort level. After sync, apply each route to the gateway in **Configured routes** before customers can call it.

## Configure the DeepSeek main account

In **Models & providers** use the **DeepSeek main account** panel to store the DeepSeek platform API key once for all DeepSeek routes. Enter the base URL (default `https://api.deepseek.com`) and the main account key. The key is encrypted at rest and is applied to every DeepSeek provider route without changing its pricing state. The panel shows how many DeepSeek routes have a stored key.

In **Add or edit an AI provider**, choose **OpenAI-compatible HTTPS** and enter the provider name, base URL, upstream model identifier, public model identifier and key. For direct DeepSeek, the seeded routes are `deepseek-flash` (V4.1 Flash) and `deepseek-v4-pro` (V4 Pro) with base URL `https://api.deepseek.com`. Set input, cached-input and output prices for wholesale and retail in USD per million tokens. Save, then select **Apply to gateway**. The provider list shows whether a key is stored, the most recent connectivity result, the remaining request allowance, and projected margins. [DeepSeek model pricing](https://api-docs.deepseek.com/quick_start/pricing/) · [New API billing settings](https://docs.newapi.pro/en/docs/guide/feature-guide/system-settings/settings-billing).

## Configure email (SMTP)

Use the **Email & SMTP** view to configure outgoing mail for verification codes and password-reset messages. Enter the SMTP host, port, implicit TLS or STARTTLS, username, password, From address and sender display name. The sender header becomes `<display name> <From address>`. A blank password keeps the stored password. Enable **Require email verification for registration** to require a six-digit email code during sign-up. The private deployment ships with `mail.privateemail.com` on port 465 with implicit TLS and sender `BF16 <info@bf16.tech>`. The Reply-To address is the same as the From address because the gateway sends a single sender header.

Use a unique route slug and public model ID for each provider route. Editing resets its request allowance and suspends the route until the administrator reapplies pricing. Changing a provider host clears the old key unless you supply a replacement. A blank key retains the stored key when the base URL stays the same.

Use [Financial management](FINANCE_GUIDE.md) for independently versioned rates, markup, operating expenses, reconciliation and cash-backed profit reports.

## Authorize a bounded technical test

The local simulated model can exercise the full private customer flow without making a provider call. A standard API account can be used for private testing where its terms permit. For a billable test in testing mode, obtain explicit approval first and enter the approval reference, maximum calls, and expiry under **Provider authorization**. The relay spends an allowance before each attempted request, including a failed connection, and blocks calls when the allowance expires or runs out. In commercial mode the open commercial gate, the provider's recorded commercial permission and a stored upstream key authorize calls, so customers are billed from their prepaid wallet without a per-request allowance. The relay supports text chat, streaming, thinking mode, function and DeepSeek web tools, vision image and file blocks, JSON output, stop sequences, logprobs, safety checks, titles, user isolation and chat prefix completion on `/beta` base URLs.

The separate commercial permission field concerns paid access by customers. It is independent of connectivity and private test approval.

## Manage customers and payments

Use **Gateway users** in the sidebar for users, token restrictions and native usage logs. Customers use the customer console at `http://localhost:8008/flashapi/wallet` through the tunnel (or `https://bf16.tech/flashapi/wallet` after launch) to view their balance, usage, payments and published prices, and to create, reveal and revoke their own API keys. For a simulated order, obtain its order ID from the payment history and select **Verify and credit wallet** in the operations console **Payments** view. A successful settlement appears in the native wallet. Keep test payments within testing mode.

In **Payments**, use the **Card payments (Stripe)** panel to save the publishable key, encrypted secret key, webhook signing secret and USD package price. The panel shows the webhook URL to register in Stripe: `https://bf16.tech/flashapi/api/stripe/webhook`. Paid checkouts are credited from signed Stripe webhooks, with a status-refresh fallback that retrieves the checkout session. For legacy receipt reconciliation, follow [Payments and reconciliation](PAYMENT_INTEGRATION.md). **Record completed refund** is an audit action for an independently reconciled refund and wallet adjustment. The command does not pay out funds or reverse wallet quota.

## Commercial access

Use the separate, clean commercial database and the [production launch runbook](PRODUCTION_RUNBOOK.md). Public HTTPS routing is gated by the commercial switch in the private operations console. Record provider permission first, then confirm the readiness checks and operator approval. Real payments require their own deployment setting and explicit administrator approval.
