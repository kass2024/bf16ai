# API documentation

The planned public base URL is https://bf16.tech/v1. The private Nginx relay currently accepts requests through the SSH tunnel at http://localhost:8008/v1. Customer keys are distinct from the DeepSeek upstream credential.

Use Authorization: Bearer with your FlashAPI model key. GET /v1/models lists accessible model IDs. POST /v1/chat/completions uses the OpenAI-compatible messages shape. Set stream to true to request a server-sent event stream. See /docs in the private website for a curl example.

HTTP 401 generally indicates missing or invalid credentials. HTTP 429 indicates a request or concurrency limit, so use capped exponential backoff. For balance or model restrictions, check dashboard usage and key permissions before retrying. The private model ID flashapi-fixture supports normal and streamed responses without a provider charge. External model channels require an operator-approved request allowance. Use GET /v1/models to discover available routes and send supported text-chat requests to POST /v1/chat/completions.

- [DeepSeek API reference](https://api-docs.deepseek.com/api/deepseek-api/)
