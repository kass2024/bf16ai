# API documentation

Use `https://bf16.tech/v1` as the base URL. Create an API key in the [customer console](https://bf16.tech/flashapi/wallet). The published catalog lists which model IDs your account can call. Customer keys are distinct from the DeepSeek upstream credential.

Use `Authorization: Bearer <key>` with your FlashAPI model key.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/v1/models` | List accessible model IDs. |
| `POST` | `/v1/chat/completions` | OpenAI-compatible chat completion, streaming or non-streaming. |

`POST /v1/chat/completions` accepts the OpenAI-compatible `messages` shape. Set `stream: true` for server-sent events. Every stream ends with `data: [DONE]`.

## Supported request features

The FlashAPI relay forwards the following DeepSeek Chat Completions features and meters the resulting tokens:

- **Text chat** with `system`, `developer`, `user`, `assistant`, `tool`, and `latest_reminder` roles, optional `name`, and multi-turn history.
- **Thinking mode** with `thinking: {"type": "enabled" | "disabled"}` and `reasoning_effort: "none" | "low" | "high" | "max"` (compatibility aliases `minimal`, `medium`, `xhigh`, `ultra` accepted). Reasoning is returned in `reasoning_content`.
- **Function tool calls** with `tools`, `tool_choice`, `tool_calls` on assistant messages and `role: "tool"` results with `tool_call_id`. DeepSeek web tools `deepseek_web_search` and `deepseek_read_url` can be declared alongside functions.
- **Vision** with `content` arrays containing `{"type":"text"}`, `{"type":"image_url", "image_url":{"url":..., "detail":"low"|"high"|"original"|"auto"}}` and `{"type":"file", "file_id":...}` or `{"type":"file", "file_data":"data:image/...;base64,...", "filename":...}` blocks. JPEG, PNG, GIF and WebP images are accepted; inline images use base64 data URLs.
- **Structured output** with `response_format: {"type":"json_object"}`, `{"type":"text"}` or `{"type":"json_schema","json_schema":{...}}` on routes that support JSON schema.
- **Sampling** with `temperature` (0-2), `top_p` (0-1), `stop` (up to 16 sequences), `logprobs`, and `top_logprobs` (0-20 with `logprobs: true`).
- **DeepSeek extensions**: `safety_check: {"level":"low"|"high"}`, `title: {"enabled":true}`, `user_id`, `reasoning_effort` including `off`, and chat prefix completion with `prefix: true` on the final assistant message (requires a `/beta` provider base URL). bf16.ai routes hash a client-supplied `user` or `user_id` into the upstream `user` field.
- **Streaming usage** is always requested (`include_usage`), so the final chunk carries `usage`.

Requests may also use `max_completion_tokens` as an alias for `max_tokens`. Output token limits are 4,096 in testing mode and 65,536 in commercial mode; omitted values default safely. Request bodies are capped at 4 MiB, prompts at about 2 MB, and at most eight images or files per request.

## Response shape

Responses include `id`, `object`, `created`, `model`, `choices`, and `usage`. The `model` field always reports the public FlashAPI model ID. Each choice message or delta can carry `role`, `content`, `reasoning_content`, `refusal`, `title`, `tool_calls`, `annotations`, and `server_tool_calls`. Choice `logprobs` is preserved when requested.

`usage` reports `prompt_tokens`, `completion_tokens`, `total_tokens`, `prompt_cache_hit_tokens`, `prompt_cache_miss_tokens`, and `prompt_tokens_details.cached_tokens` / `completion_tokens_details.reasoning_tokens`. Upstream wholesale rates, provider identifiers and billing metadata are not returned.

## Examples

```bash
curl https://bf16.tech/v1/chat/completions \
  -H "Authorization: Bearer $FLASHAPI_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek-flash",
    "messages": [{"role": "user", "content": "Hello"}],
    "stream": true
  }'
```

```python
from openai import OpenAI

client = OpenAI(base_url="https://bf16.tech/v1", api_key="YOUR_FLASHAPI_KEY")
reply = client.chat.completions.create(
    model="deepseek-flash",
    messages=[{"role": "user", "content": "Return JSON with a greeting."}],
    response_format={"type": "json_object"},
)
print(reply.choices[0].message.content)
```

```python
# Thinking mode with tool calling
reply = client.chat.completions.create(
    model="deepseek-flash",
    messages=[{"role": "user", "content": "What is the weather in London?"}],
    tools=[{"type": "function", "function": {
        "name": "get_weather", "description": "Current weather",
        "parameters": {"type": "object", "properties": {"city": {"type": "string"}}, "required": ["city"]},
    }}],
    extra_body={"thinking": {"type": "enabled"}, "reasoning_effort": "low"},
)
```

## Errors and limits

| Status | Meaning | What to do |
| --- | --- | --- |
| `401` | Missing or invalid credentials | Check the key, expiry and whether it was revoked. |
| `402` | Insufficient wallet balance | Top up in the customer console. |
| `403` | Model or commercial access not available | Check the key's model restrictions, the published catalog, and account status. |
| `429` | Rate or concurrency limit | Retry with capped exponential backoff and jitter. |

The private model ID `flashapi-fixture` supports normal and streamed responses without a provider charge. External model channels require an operator-approved request allowance in testing mode, or a recorded commercial permission and open commercial gate in commercial mode. Usage is billed per token at the published retail rates, with cached input and output tokens metered separately.

## Customer console operations endpoints

The customer console signs in through New API and calls these operations endpoints with the resulting bearer token and `New-Api-User` header:

| Endpoint | Purpose |
| --- | --- |
| `GET /flashapi/api/portal` | Wallet balance in USD, usage windows, per-model usage, recent requests and published catalog. |
| `GET /flashapi/api/keys` | List the signed-in customer's gateway API keys without secret values. |
| `POST /flashapi/api/keys` | Create a key with optional USD spending limit, expiry and allowed published models. |
| `POST /flashapi/api/keys/{id}/reveal` | Reveal one key for copying. |
| `DELETE /flashapi/api/keys/{id}` | Revoke one key immediately. |

`GET /flashapi/api/catalog` is public and returns only published model IDs, names, category (`standard`, `uncensored` or `simulated`) and retail prices in USD per million tokens. Upstream keys, wholesale rates and base URLs are never returned.

- [DeepSeek API reference](https://api-docs.deepseek.com/api/deepseek-api/)
