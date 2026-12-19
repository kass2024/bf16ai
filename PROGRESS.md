# FlashAPI progress

The 2026-12-19 change set prepared the dedicated AlmaLinux 9.9 VPS and served the public setup page over HTTPS. New API v1.0.0-rc.53, PostgreSQL and Redis operate on private networks. The gateway administrator and private customer/key smoke checks are complete. The dedicated SSH administrator was not created after the operator opted to keep the original access. The broader revision references an original master prompt that was not provided.

Work remains on business-specific policies and support, SMTP verification, authorized DeepSeek configuration, real end-to-end billing, automated M-Pesa verification and reconciliation, and the separately approved public launch. Current payment work covers a staged deposit migration and a sandbox Daraja test client. See PRODUCTION_AUDIT.md for the verification record.

The Let's Encrypt renewal dry run passed. The daily PostgreSQL backup and isolated restore unit completed on the VPS. Eight concurrent test submissions converged on one sandbox receipt. The private stack recovered after a Docker restart and retained its users. A lightweight HTTP smoke run passed all 40 requests.

The [customer guide](CUSTOMER_GUIDE.md) and [production launch runbook](PRODUCTION_RUNBOOK.md) now document the customer journey, the operator-only HTTPS pilot, acceptance checks, and recovery steps. The guides are in the project checkout.

The standard DeepSeek account is active. The revised operating requirements are in REQUIREMENTS.md. Private development and testing proceed independently of commercial clarification. Testing now includes the provider console, the customer wallet, a deterministic local model, simulated wallet settlement, scoped request approvals, and commercial gate controls.

The public product site, documentation, status and support routes returned HTTP 200. Login, setup, relay and private operations remained inaccessible externally. Five Compose services were healthy. The wallet and key smoke test passed with a simulated payment and local text responses, including concurrent settlement, streaming, exact deductions, zero-balance denial and revocation. The local Daraja double verified checkout, deliberate callback mismatch, matching receipt and duplicate prevention. The upstream double verified one allowed call across four concurrent attempts and zero outbound connections before approval. The PostgreSQL restore job and health check passed.

Next dependencies for real tests are the operator-entered upstream key, explicit spend approval, and Safaricom sandbox credentials. Commercial approval remains independent. Real refund payout and wallet reversal, SMTP delivery and commercial launch verification remain open.

Financial management is available in the private console. It includes rate revisions, guarded retail publication, actual gateway wallet charges, provider usage and statement reconciliation, FX, fees and expenses, balance and margin alerts, and cash-backed customer liabilities. See [the financial management guide](FINANCE_GUIDE.md). Real DeepSeek statement reconciliation and live merchant testing require genuine provider and payment records.
