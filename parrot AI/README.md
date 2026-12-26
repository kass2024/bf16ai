# White-label AI SaaS for reselling

A complete chat platform with your own brand, customer accounts, paid plans, usage limits, built-in API selling, vouchers and a reseller program. It uses the DeepSeek API and optional bf16.ai uncensored models. It needs Node.js 24 or newer and nothing else.

## Deployment in this workspace
The Bf16Tech deployment runs at https://chatai.bf16.tech behind Nginx with a Let's Encrypt certificate. Administrators manage the upstream DeepSeek and bf16.ai reselling keys from the admin **Providers** view; keys are encrypted at rest in the application database and shown only to signed-in administrators with eye toggles and balance checks. See [deploy/DEPLOY.md](deploy/DEPLOY.md) for the Docker Compose layout, environment variables, backup timer and verification steps. Secrets stay only in the root-owned `/opt/chatai/.env`, the encrypted database and `/root/.chatai-provider-keys` on the server.

## Start it on this computer
1. Create an API key at https://platform.deepseek.com and add some balance.
2. Open the file `.env` in Notepad and paste the key after `DEEPSEEK_API_KEY=`. Save.
3. Double-click `start.bat`. Your browser opens http://localhost:3000. If the page is blank, wait a moment and refresh.
4. Create the first account. **The first account becomes the admin.**
5. Open Settings > Admin panel and set your brand, prices, payment details, terms and privacy policy.

## What is included
- **Chat product**: branded chat UI, history, search, streaming answers, thinking mode, web search, image and text file attachments, usage allowance per plan.
- **Plans and limits**: Free, Plus and Pro (editable). Each plan sets price, AI budget, available models, web search, images and API access.
- **Payments**: customers pay you directly, submit a reference, and you approve or reject the payment in Admin > Payments. Approval adds 30 days.
- **Billing history and usage**: customers see invoices/payment history and their daily usage in Settings.
- **Vouchers**: admin can create single-use redeem codes in bulk (plan + days + optional expiry). Customers redeem them in Settings or the Plans dialog. Codes can be revoked.
- **Reseller program**: customers apply to become resellers from the Reseller page. Admin approves them with a commission percentage (or enables any customer directly). Every reseller gets a referral link (`/?ref=CODE`); referred sign-ups are tracked; when you approve a payment from a referred customer, commission is credited automatically. Resellers request payouts and admin marks them paid or rejected.
- **Customer API keys**: each customer can create up to 10 API keys and call the OpenAI-compatible endpoint `/api/v1/chat/completions` (streaming and non-streaming) using their plan's models and AI budget. API calls are counted like chat usage.
- **Admin tools**: overview metrics (revenue, costs, resellers, commissions, API requests, vouchers), customers, plans, payments, resellers, vouchers, settings, CSV exports (customers, payments, usage, commissions, payouts).
- **Legal pages** with editable terms and privacy policy.

## How you get paid
A customer picks a plan, sees your payment details, pays you directly and enters the payment reference. You check that the money arrived, then press Approve in Admin > Payments. The plan runs for 30 days.

## How your profit is protected
Every plan has an "AI budget": the most DeepSeek cost one customer can use in 30 days (chat and API keys). When it is used up, chat and API calls stop until the next period or an upgrade. One answer can go slightly over, mostly with web search. Costs are counted at DeepSeek's peak prices of 26 December 2026. If DeepSeek changes prices, update `PRICE` near the top of `server.js`.

## Reseller program
- Admin > Settings sets default commission (`reseller_commission`, default 20%), minimum payout (`reseller_payout_min`, default 20) and whether applications are open (`reseller_apply_open`).
- Reseller flow: customer applies on `/reseller` → admin approves in Admin > Resellers → reseller shares link → referred customers sign up → admin approves their payment → commission is added to the reseller balance → reseller requests payout → admin marks payout paid or rejected.
- Commissions are a percentage of the approved payment amount. Pending payout requests reduce the available balance so a reseller cannot request the same money twice.

## Customer API
Create a key in Settings > API keys (or Admin > Plans can disable API access per plan).

```bash
curl http://localhost:3000/api/v1/chat/completions \
  -H "Authorization: Bearer sk-..." \
  -H "Content-Type: application/json" \
  -d '{"model":"fast","messages":[{"role":"user","content":"Hello"}],"stream":false}'
```

- Models: `fast`, `think`, `pro`, `uncensored` (aliases `deepseek-flash`, `deepseek-thinking`, `deepseek-v4-pro`, `deepseek/deepseek-v4.1-flash-uncensored` are accepted). `uncensored` routes to bf16.ai and needs `BF16_API_KEY`.
- Supports `messages` (roles `system`, `user`, `assistant`), `max_tokens`, `temperature` (0–2) and `stream` (SSE).
- `GET /api/v1/models` lists models. Errors use `{ "error": { "message", "type" } }`.
- API access requires the plan's "API access" checkbox and the global "Allow customer API keys" setting.

## Before selling to the public
- Host it on a server with a domain and HTTPS (for example a small VPS with Caddy in front). Set `PUBLIC_URL=https://yourdomain.com`. With Caddy on the same server, keep `HOST=127.0.0.1` and set `TRUST_PROXY=1`.
- Create your admin account before the site is reachable by others.
- Have the draft terms and privacy policy checked by a lawyer. Add your reseller terms if you run the partner program.
- DeepSeek's terms (April 2026) say you must tell users that answers are AI-generated, have your own user agreement and privacy policy, keep your API key secret, and not use DeepSeek's name or logo in your branding or claim a partnership. Read them yourself: https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html
- Back up the `data` folder regularly, with the platform stopped. It holds every account, chat and ledger entry.
- Payouts and payment approvals are manual by design. Never share your `.env` or API keys.

## Not included yet
Automatic card or mobile money payments, email sending (verification and "forgot password" emails; reset passwords in Admin > Customers), Google login, PDF and Word files, image generation, voice, and multi-tenant white-label brands per reseller.

## Tests
`npm test` (or `node --test test/platform.test.js test/saas.test.js`) runs against a stand-in server and costs nothing. It covers chat, plans and payments, reseller commissions and payouts, vouchers, API keys and the OpenAI-compatible endpoint, usage/billing history and CSV exports.
