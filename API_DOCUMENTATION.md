# API documentation

The planned public base URL is https://bf16.tech/v1. The private Nginx relay currently accepts requests through the SSH tunnel at http://localhost:8008/v1. Customer keys are distinct from the DeepSeek upstream credential.

Use Authorization: Bearer with your FlashAPI model key. GET /v1/models lists accessible model IDs. POST /v1/chat/completions uses the OpenAI-compatible messages shape. Set stream to true to request a server-sent event stream. See /docs in the private website for a curl example.

HTTP 401 generally indicates missing or invalid credentials. HTTP 429 indicates a request or concurrency limit, so use capped exponential backoff. For balance or model restrictions, check dashboard usage and key permissions before retrying. The private model ID flashapi-fixture supports normal and streamed responses without a provider charge. External model channels require an operator-approved request allowance. Use GET /v1/models to discover available routes and send supported text-chat requests to POST /v1/chat/completions.

## Customer console endpoints

The customer console signs in through New API and calls these operations endpoints with the resulting bearer token and `New-Api-User` header:

| Endpoint | Purpose |
| --- | --- |
| `GET /flashapi/api/portal` | Wallet balance, KES estimate, usage windows, per-model usage, recent requests and published catalog. |
| `GET /flashapi/api/keys` | List the signed-in customer's gateway API keys without secret values. |
| `POST /flashapi/api/keys` | Create a key with optional USD spending limit, expiry and allowed published models. |
| `POST /flashapi/api/keys/{id}/reveal` | Reveal one key for copying. |
| `DELETE /flashapi/api/keys/{id}` | Revoke one key immediately. |

`GET /flashapi/api/catalog` is public and returns only published model IDs, names and retail prices in USD per million tokens, with the current wallet KES/USD rate. Upstream keys, wholesale rates and base URLs are never returned.

- [DeepSeek API reference](https://api-docs.deepseek.com/api/deepseek-api/)
