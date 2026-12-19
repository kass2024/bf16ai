# Payments and reconciliation

Payments are disabled for the public preview. The FlashAPI payment schema records verified KES deposits. Amounts use integer minor units, receipts are unique within the sandbox or production environment, and a checkout identifier cannot be reused there. Identical retries return the original deposit ID. Contradictory evidence causes an error.

For a sandbox manual deposit, inspect the merchant statement independently and run services/payments/record-deposit.sh with the receipt, customer reference, amount in KES minor units, statement reference, and operator identifier. Never accept a submitted screenshot as settlement evidence. The command records the sandbox deposit and leaves the New API wallet untouched.

services/payments/daraja_sandbox.py supports authenticated STK initiation and status queries against Safaricom's sandbox. Supply DARAJA_SANDBOX_SHORTCODE, DARAJA_SANDBOX_PASSKEY, DARAJA_SANDBOX_CONSUMER_KEY and DARAJA_SANDBOX_CONSUMER_SECRET privately. Use only a Safaricom sandbox test number and a controlled HTTPS callback. A successful push response acknowledges creation of a checkout. Before settlement, match the provider status, saved checkout, original amount, merchant account, and reconciled receipt. Production needs an authenticated callback workflow, a transactional wallet-credit adapter, refund handling, and reconciliation against real merchant evidence.

The deposit view is an intake report. Earned revenue must come from settled usage. Finance reporting still needs a versioned KES/USD rate, effective wholesale pricing or provider invoices, and verified consumption and refunds before calculating gross profit.

- [Safaricom Daraja M-Pesa Express](https://developer.safaricom.co.ke/apis/MpesaExpressSimulate)
