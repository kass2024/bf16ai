# Payments and reconciliation

Customer payments and the native New API wallet connect through a versioned PostgreSQL order ledger. Each order stores the customer, KES amount in minor units, fixed whole-USD wallet package, and the exchange rate at checkout. Wallet credits use New API's native top-up completion endpoint. An order, merchant receipt, and native top-up reference identify a single settlement. A retry uses the same reference and checks whether the native wallet already settled the order.

## Test a wallet payment without funds

1. Open the private customer wallet and place a **Simulated payment** order.
2. As the FlashAPI administrator, open **Payments and reconciliation**. Enter the order ID and select **Verify and credit wallet**. A generated `SIM…` receipt identifies the test deposit.
3. Refresh the customer's balance and use the local simulated model. The prepaid balance should reflect the simulated deposit and native token charge.

The original sandbox receipt intake tool and SQL migration are still available for reconciliation work. The customer-facing flow uses the newer `flashops.payment_order` ledger.

## Daraja STK Push

Configure the matching environment with `DARAJA_SANDBOX_CONSUMER_KEY`, `DARAJA_SANDBOX_CONSUMER_SECRET`, `DARAJA_SANDBOX_SHORTCODE`, `DARAJA_SANDBOX_PASSKEY`, `DARAJA_SANDBOX_ENABLED=true`, and `OPS_CALLBACK_ORIGIN=https://bf16.tech`. Production uses the corresponding `DARAJA_LIVE_` values in the separate commercial database, deployment setting `OPS_LIVE_PAYMENTS=true`, and confirmed live-payment approval in the operations console. Use only the provider's sandbox test phone for sandbox checkout. [Safaricom M-Pesa Express](https://developer.safaricom.co.ke/apis/MpesaExpressSimulate).

The customer creates a package order and requests an STK prompt from the wallet. Initiation records a controlled callback URL and the checkout ID. The callback stores limited evidence. Before crediting, verify the exact receipt, merchant statement, original KES amount and checkout reference. The server queries Daraja to confirm the request and checks the successful result against the saved evidence. An ambiguous timeout puts the order in review. Reconcile it before scheduling another payment prompt.

If you run a manual merchant statement reconciliation, enter the verified merchant receipt and a statement reference from the approved account. Duplicate receipts with conflicting orders are rejected. Keep actual merchant payout and test activity separate.

## Refunds and financial reporting

Reconcile any confirmed payout and the corresponding native wallet adjustment before using **Record completed refund**. The refund entry records the operator, evidence reference, and order state. Automated payout, automatic wallet reversal and a verified live refund still require completion before a paid launch.

The provider activity report separates synthetic activity from upstream usage and records missing usage metadata. Wholesale costs use the saved input, cached-input and output prices. List retail amounts are estimates. Use native settled usage logs, actual provider invoices, applicable exchange rates, fees, and reconciled refunds to finalize gross profit. Customer deposits remain separate from revenue.
