# Payments and reconciliation

Customer payments and the native New API wallet connect through a versioned PostgreSQL order ledger. Each order stores the customer, payment method, amount in minor units, fixed whole-USD wallet package, currency and exchange metadata for legacy records. Wallet credits use New API's native top-up completion endpoint. An order, verified receipt and native top-up reference identify a single settlement. A retry uses the same reference and checks whether the native wallet already settled the order.

## Stripe card checkout (global)

1. In the operations console **Payments** view, enter the Stripe publishable key, secret key, webhook signing secret and the USD price in cents for one wallet credit unit. Save with **Enable card payments** selected.
2. Register `https://bf16.tech/flashapi/api/stripe/webhook` in Stripe for `checkout.session.completed`, `checkout.session.async_payment_succeeded` and `checkout.session.expired`, and paste its signing secret into the panel.
3. The customer chooses a USD package in the customer console and opens Stripe Checkout. The order stores the checkout session ID before the customer pays.
4. Stripe signs the webhook. The server verifies the signature and freshness, confirms the order and session match, and credits the native wallet once. The server also checks pending checkout sessions when the customer view refreshes, as a webhook fallback. An expired session marks the order failed.

Stripe keys are stored encrypted in the operations database and are never returned to the browser. Use test keys in testing mode and only enable live keys on the separate approved commercial deployment.

## Test a wallet payment without funds

1. Open the private customer wallet and place a **Simulated payment** order.
2. As the FlashAPI administrator, open **Payments and reconciliation**. Enter the order ID and select **Verify and credit wallet**. A generated `SIM…` receipt identifies the test deposit.
3. Refresh the customer's balance and use the local simulated model. The prepaid balance should reflect the simulated deposit and native token charge.

## Refunds and financial reporting

Reconcile any confirmed refund and the corresponding native wallet adjustment before using **Record completed refund**. The refund entry records the operator, evidence reference, and order state. Automated payout, automatic wallet reversal and a verified live refund still require completion before a paid launch.

The provider activity report separates synthetic activity from upstream usage and records missing usage metadata. Wholesale costs use the saved input, cached-input and output prices. List retail amounts are estimates. Use native settled usage logs, actual provider invoices, applicable fees, and reconciled refunds to finalize gross profit. Customer deposits remain separate from revenue.
