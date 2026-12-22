#!/usr/bin/env python3
import hashlib
import unittest

from providers import MAX_OUTPUT_TOKENS, chat_payload, public_completion


def payload(body):
    return chat_payload(body, "upstream-model")


class ProviderFeatures(unittest.TestCase):
    def test_plain_text_request_keeps_existing_shape(self):
        result = payload({"model": "public", "messages": [{"role": "user", "content": "Hello"}], "max_tokens": 32})
        self.assertEqual(result, {"model": "upstream-model", "messages": [{"role": "user", "content": "Hello"}],
                                  "max_tokens": 32, "stream": False})

    def test_stream_always_requests_usage(self):
        result = payload({"messages": [{"role": "user", "content": "Hi"}], "stream": True})
        self.assertTrue(result["stream"])
        self.assertEqual(result["stream_options"], {"include_usage": True})

    def test_thinking_and_sampling_controls(self):
        result = payload({
            "messages": [{"role": "user", "content": "Hi"}],
            "thinking": {"type": "enabled"}, "reasoning_effort": "max",
            "temperature": 0.2, "top_p": 0.9, "stop": ["END", "\n\n"],
            "response_format": {"type": "json_object"}, "safety_check": {"level": "high"},
            "title": {"enabled": True}, "user_id": "customer-42",
            "presence_penalty": 1, "frequency_penalty": 1, "extra_field": "dropped",
        })
        self.assertEqual(result["thinking"], {"type": "enabled"})
        self.assertEqual(result["reasoning_effort"], "max")
        self.assertEqual(result["temperature"], 0.2)
        self.assertEqual(result["top_p"], 0.9)
        self.assertEqual(result["stop"], ["END", "\n\n"])
        self.assertEqual(result["response_format"], {"type": "json_object"})
        self.assertEqual(result["safety_check"], {"level": "high"})
        self.assertEqual(result["title"], {"enabled": True})
        self.assertEqual(result["user_id"], "customer-42")
        self.assertNotIn("presence_penalty", result)
        self.assertNotIn("extra_field", result)

    def test_max_completion_tokens_alias_and_default(self):
        self.assertEqual(payload({"messages": [{"role": "user", "content": "x"}], "max_completion_tokens": 99})["max_tokens"], 99)
        self.assertGreater(payload({"messages": [{"role": "user", "content": "x"}]})["max_tokens"], 0)
        with self.assertRaises(ValueError):
            payload({"messages": [{"role": "user", "content": "x"}], "max_tokens": MAX_OUTPUT_TOKENS + 1})

    def test_tool_calls_round_trip(self):
        call = {"id": "call_1", "type": "function", "function": {"name": "get_weather", "arguments": "{\"city\":\"London\"}"}}
        result = payload({
            "messages": [
                {"role": "user", "content": "Weather?"},
                {"role": "assistant", "content": None, "reasoning_content": "I should call a tool.",
                 "tool_calls": [call]},
                {"role": "tool", "tool_call_id": "call_1", "content": "24 C"},
            ],
            "tools": [
                {"type": "function", "function": {"name": "get_weather", "description": "Weather", "strict": True,
                                                  "parameters": {"type": "object", "properties": {"city": {"type": "string"}}}}},
                {"type": "deepseek_web_search"},
            ],
            "tool_choice": {"type": "function", "function": {"name": "get_weather"}},
        })
        assistant = result["messages"][1]
        self.assertIsNone(assistant["content"])
        self.assertEqual(assistant["reasoning_content"], "I should call a tool.")
        self.assertEqual(assistant["tool_calls"], [call])
        self.assertEqual(result["messages"][2], {"role": "tool", "tool_call_id": "call_1", "content": "24 C"})
        self.assertEqual(result["tools"][0]["function"]["strict"], True)
        self.assertEqual(result["tools"][1], {"type": "deepseek_web_search"})
        self.assertEqual(result["tool_choice"], {"type": "function", "function": {"name": "get_weather"}})

    def test_chat_prefix_completion_flag(self):
        result = payload({"messages": [
            {"role": "user", "content": "Write a function"},
            {"role": "assistant", "content": "```python\n", "prefix": True},
        ], "stop": ["```"]})
        self.assertEqual(result["messages"][1], {"role": "assistant", "content": "```python\n", "prefix": True})
        self.assertEqual(result["stop"], ["```"])
        with self.assertRaises(ValueError):
            payload({"messages": [{"role": "assistant", "content": "x", "prefix": "yes"}]})

    def test_vision_content_blocks(self):
        image = "data:image/png;base64," + "A" * 40
        result = payload({"messages": [{"role": "user", "content": [
            {"type": "text", "text": "Describe"},
            {"type": "image_url", "image_url": {"url": image, "detail": "low"}},
            {"type": "file", "file_id": "file-api-abc123"},
        ]}]})
        blocks = result["messages"][0]["content"]
        self.assertEqual(blocks[1]["image_url"], {"url": image, "detail": "low"})
        self.assertEqual(blocks[2], {"type": "file", "file_id": "file-api-abc123"})

    def test_logprobs_and_user_id_validation(self):
        result = payload({"messages": [{"role": "user", "content": "x"}], "logprobs": True, "top_logprobs": 5})
        self.assertEqual(result["logprobs"], True)
        self.assertEqual(result["top_logprobs"], 5)
        for override in (
            {"logprobs": False, "top_logprobs": 5},
            {"top_logprobs": 21, "logprobs": True},
            {"thinking": {"type": "maybe"}},
            {"reasoning_effort": "extreme"},
            {"temperature": 3},
            {"top_p": 0},
            {"response_format": {"type": "markdown"}},
            {"stop": ["x"] * 17},
            {"stop": ""},
            {"safety_check": {"level": "medium"}},
            {"title": {"enabled": "yes"}},
            {"user_id": "has space"},
            {"tools": [{"type": "unknown"}]},
            {"tool_choice": "sometimes"},
            {"messages": [{"role": "user", "content": [{"type": "video"}]}]},
            {"messages": [{"role": "tool", "content": "x"}]},
            {"messages": [{"role": "assistant", "content": None, "tool_calls": [{"id": "bad id", "type": "function",
                "function": {"name": "x", "arguments": "{}"}}]}]},
            {"messages": [{"role": "user", "content": [{"type": "image_url", "image_url": {"url": "data:text/plain;base64,AAAAAAAAAAAAAAAAAAAA"}}]}]},
        ):
            with self.subTest(override=override):
                with self.assertRaises(ValueError):
                    payload({"messages": [{"role": "user", "content": "x"}], **override})

    def test_too_many_images_are_rejected(self):
        block = {"type": "image_url", "image_url": {"url": "https://example.com/a.jpg"}}
        with self.assertRaises(ValueError):
            payload({"messages": [{"role": "user", "content": [block] * 9}]})
        result = payload({"messages": [{"role": "user", "content": [block] * 8}]})
        self.assertEqual(len(result["messages"][0]["content"]), 8)

    def test_public_completion_keeps_tools_reasoning_and_citations(self):
        upstream = {
            "id": "chatcmpl-1", "object": "chat.completion", "created": 10, "model": "upstream",
            "system_fingerprint": "fp", "provider_key": "private", "cost": 1.5,
            "choices": [{
                "index": 0, "finish_reason": "tool_calls", "cost": 2,
                "logprobs": {"content": [{"token": "hi", "logprob": -0.1}]},
                "message": {
                    "role": "assistant", "content": None, "reasoning_content": "thinking",
                    "title": "Weather chat", "cost": 3, "wholesale_cost": "0.01",
                    "tool_calls": [{"id": "call_1", "type": "function", "cost": 4,
                                    "function": {"name": "get_weather", "arguments": "{}", "cost": 5}}],
                    "annotations": [{"type": "url_citation", "url": "https://example.com", "title": "Example"}],
                    "server_tool_calls": [{"id": "s1", "type": "web_search"}],
                },
            }],
            "usage": {"prompt_tokens": 6, "completion_tokens": 3, "total_tokens": 9,
                      "wholesale_cost_usd": "0.03", "server_tool_use": {"tool_search": 1},
                      "prompt_tokens_details": {"cached_tokens": 2, "cache_cost": 5},
                      "completion_tokens_details": {"reasoning_tokens": 2, "safety_tokens": 1}},
        }
        result = public_completion(upstream, "retail-model")
        self.assertEqual(result["model"], "retail-model")
        self.assertNotIn("provider_key", result)
        self.assertNotIn("cost", result)
        choice = result["choices"][0]
        message = choice["message"]
        self.assertEqual(message["role"], "assistant")
        self.assertIsNone(message["content"])
        self.assertEqual(message["reasoning_content"], "thinking")
        self.assertEqual(message["title"], "Weather chat")
        self.assertEqual(message["tool_calls"], [{"id": "call_1", "type": "function",
                                                   "function": {"name": "get_weather", "arguments": "{}"}}])
        self.assertEqual(message["annotations"], [{"type": "url_citation", "url": "https://example.com", "title": "Example"}])
        self.assertEqual(message["server_tool_calls"], [{"id": "s1", "type": "web_search"}])
        self.assertNotIn("cost", message)
        self.assertEqual(choice["logprobs"], {"content": [{"token": "hi", "logprob": -0.1}]})
        self.assertEqual(result["usage"], {
            "prompt_tokens": 6, "completion_tokens": 3, "total_tokens": 9,
            "prompt_tokens_details": {"cached_tokens": 2},
            "completion_tokens_details": {"reasoning_tokens": 2},
        })

    def test_json_schema_reasoning_off_and_hashed_user(self):
        schema = {"name": "answer", "strict": True, "schema": {"type": "object", "properties": {"ok": {"type": "boolean"}}}}
        result = payload({
            "messages": [{"role": "user", "content": "x"}], "reasoning_effort": "off",
            "response_format": {"type": "json_schema", "json_schema": schema}, "user": "alice@example.com",
        })
        self.assertEqual(result["reasoning_effort"], "off")
        self.assertEqual(result["response_format"], {"type": "json_schema", "json_schema": schema})
        self.assertNotIn("user", result)
        hashed = chat_payload({
            "messages": [{"role": "user", "content": "x"}], "user": "alice@example.com",
        }, "upstream-model", hash_user=True)
        self.assertEqual(hashed["user"], hashlib.sha256(b"alice@example.com").hexdigest()[:32])
        self.assertNotIn("alice@example.com", hashed["user"])
        with self.assertRaises(ValueError):
            payload({"messages": [{"role": "user", "content": "x"}], "response_format": {"type": "json_schema", "json_schema": "no"}})

    def test_stream_delta_keeps_tool_and_reasoning_fields(self):
        event = {
            "id": "chatcmpl-2", "object": "chat.completion.chunk", "created": 11,
            "choices": [{"index": 0, "delta": {"role": "assistant", "reasoning_content": "step",
                                               "tool_calls": [{"id": "call_1", "type": "function",
                                                               "function": {"name": "f", "arguments": "{\"a\":"}}]},
                          "finish_reason": None}],
            "usage": None,
        }
        result = public_completion(event, "retail-model")
        delta = result["choices"][0]["delta"]
        self.assertEqual(delta["reasoning_content"], "step")
        self.assertEqual(delta["tool_calls"][0]["function"]["arguments"], "{\"a\":")
        self.assertIsNone(result["usage"])


if __name__ == "__main__":
    unittest.main()
