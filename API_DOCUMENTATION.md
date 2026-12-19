# API documentation

The planned public base URL is https://bf16.tech/v1. The private Nginx relay currently accepts requests through the SSH tunnel at http://localhost:8008/v1. Customer keys are distinct from the DeepSeek upstream credential.

Use Authorization: Bearer with your FlashAPI model key. GET /v1/models lists accessible model IDs. POST /v1/chat/completions uses the OpenAI-compatible messages shape. Set stream to true to request a server-sent event stream. See /docs in the private website for a curl example.

HTTP 401 generally indicates missing or invalid credentials. HTTP 429 indicates a request or concurrency limit, so use capped exponential backoff. For balance or model restrictions, check dashboard usage and key permissions before retrying. DeepSeek response generation and streaming will require a configured and authorized model channel.

- [DeepSeek API reference](https://api-docs.deepseek.com/api/deepseek-api/)
