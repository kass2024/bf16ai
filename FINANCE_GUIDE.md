# FlashAPI financial management

Open **Financial management** in the private operations console at `http://localhost:8008/admin` through the [SSH tunnel](DEPLOYMENT.md). Financial reports, provider prices, balances, and evidence entries require the FlashAPI root role. The customer console continues to use the native gateway wallet and its published retail prices.

## DeepSeek rates

All figures are USD per million tokens. The seeded routes are `deepseek-flash` (DeepSeek V4.1 Flash) and `deepseek-v4-pro` (DeepSeek V4 Pro). Both use the same peak and off-peak schedule and a 100% markup over the peak wholesale rate for the fixed retail tariff.

| Model | Token type | Peak wholesale | Off-peak wholesale | Fixed retail |
| --- | --- | ---: | ---: | ---: |
| `deepseek-flash` | Cached input | $0.006 | $0.003 | $0.012 |
| `deepseek-flash` | Uncached input | $0.30 | $0.15 | $0.60 |
| `deepseek-flash` | Output | $1.20 | $0.60 | $2.40 |
| `deepseek-v4-pro` | Cached input | $0.044 | $0.022 | $0.088 |
| `deepseek-v4-pro` | Uncached input | $1.32 | $0.66 | $2.64 |
| `deepseek-v4-pro` | Output | $3.96 | $1.98 | $7.92 |

Peak windows are 01:00–04:00 and 06:00–10:00 UTC, Monday through Friday, excluding Chinese public holidays. The rate model uses the time at which FlashAPI admits the upstream attempt. The calendar is editable and ships with the 2026 and 2027 official schedules. A potential peak window in an unconfirmed year uses the peak rate conservatively and is marked `peak-calendar-pending`. Rate selection is subject to reconciliation against DeepSeek's billing evidence. [DeepSeek models and pricing](https://api-docs.deepseek.com/quick_start/pricing/) · [2026 calendar](https://en.bjhd.gov.cn/workinginhaidian/supportingservices/publicholidays/202512/t20251211_4797062.shtml) · [2027 calendar](https://english.beijing.gov.cn/latest/news/202611/t20261109_4937887.html).

## Publish and change prices

Use **Provider pricing and margin** to set peak and off-peak rates, then select a fixed price or percentage markup. Markup applies to the higher wholesale price for each token type and produces a fixed retail tariff. A 100% markup on the seeded peak rates produces the fixed prices in the table. This is a 50% modeled gross margin at peak and 75% off-peak for the same token mix, before fees and expenses.

Save the rate revision and select **Apply to gateway** in **AI providers and model pricing**. The tariff is versioned. Existing request snapshots remain available for reconciliation. Publishing requires retail to cover each wholesale rate. The external relay verifies that the native gateway ratios and default group match the saved retail tariff before attempting a paid upstream call. Keep native FlashAPI model pricing changes in this interface. The native wallet deducts quota and records actual integer charges. FlashAPI uses the resulting log and its correlation ID for reports. [New API billing settings](https://docs.newapi.pro/en/docs/guide/feature-guide/system-settings/settings-billing).

## Reporting and reconciliation

- Choose daily, weekly, or monthly and select the testing or commercial report scope. A report can be viewed in either operating mode. Expense and statement entries are recorded in the instance's active mode. Weeks start Monday and periods use Nairobi time. The report separates actual deposits, recognized earnings, upstream cost, gross profit, payment fees, hosting, other operating expenses, operating profit, and current customer balances.
- A location-independent request ID links measured provider usage to its actual native charge, customer, API key ID, and model. Missing usage is flagged. Usage-rated cost uses the token counts returned by the provider and the request's price snapshot. Reports show per-request confirmations when an actual cost is available.
- Enter a verified request cost or provider daily statement from the billing export. The provider-day statement replaces usage-rated and request-confirmed amounts for that day in totals. It does not allocate invoice differences to individual requests or customers. The report shows the difference and flags attempts without a matching charge. Reconcile using the provider project's or key's matching scope and Nairobi service date. [DeepSeek API billing and support](https://platform.deepseek.com/usage).
- For multiple provider-day totals, paste CSV with the exact header `date,provider_slug,amount,currency,reference` and one verified row per provider and Nairobi day. The import accepts USD or KES. Duplicate evidence or an invalid row rejects the batch without posting a partial import.
- Record actual processing fees against credited real orders and enter hosting and other expenses with the receipt reference and actual date. The FX register stores the approved KES per USD rate and its source. New checkout quotes and KES expense entries keep the conversion they used.
- Outstanding wallet balances come from native wallet quota. The cash-backed liability tracks recorded paid credits as they are consumed or refunded. Promotional or test credits do not create earned cash revenue. The report shows disagreements between the cash ledger and the wallet rather than forcing a match. Review wallet adjustments and refund evidence before closing a period.

## Alerts and remaining external checks

The balance timer uses DeepSeek's read-only balance endpoint every 15 minutes after the key is configured for the official host. A low balance or failed lookup appears in the finance dashboard and is logged by systemd. The initial thresholds are USD 5 for upstream balance and 15% for gross margin. Change them in **Exchange rate, calendar and alerts**. Balance amounts reported in CNY stay in their native currency. The USD threshold applies to USD balances. [DeepSeek balance endpoint](https://api-docs.deepseek.com/api/get-user-balance/).

Testing mode can verify retail debits, fees, statements, and liabilities with fixtures or rolled-back transactions. Real provider cost reconciliation requires genuine billing evidence. Configure the key privately and obtain explicit approval before making a billable inference request. Commercial access remains a separate administrator decision.
