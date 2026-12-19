"""Narrow, budgeted OpenAI-compatible upstream forwarding."""
from decimal import Decimal, InvalidOperation
import http.client
import ipaddress
import json
import os
import re
import socket
import ssl
import time
from urllib.parse import urlsplit
from uuid import uuid4

from flask import Response, abort, jsonify

import finance
from store import transaction

MODE = os.environ.get("FLASHAPI_MODE", "testing")
if MODE not in {"testing", "commercial"}:
    raise RuntimeError("Invalid FLASHAPI_MODE.")
MILLION = Decimal(1_000_000)
MODEL_ID = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,79}")
SLUG = re.compile(r"[a-z0-9][a-z0-9-]{1,39}")


def numeric(value, minimum=Decimal(0)):
    try:
        number = Decimal(str(value))
        if not number.is_finite() or not minimum <= number <= Decimal("9999999"):
            raise ValueError
        return number.quantize(Decimal("0.00000001"))
    except (InvalidOperation, ValueError) as error:
        raise ValueError("Enter a valid price in USD per million tokens.") from error


def origin(base):
    try:
        target = urlsplit(base)
        if (
            target.scheme != "https" or not target.hostname or target.username or target.password
            or target.query or target.fragment or target.port not in (None, 443)
            or not re.fullmatch(r"[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+", target.hostname)
            or target.hostname.rsplit(".", 1)[-1].isdigit()
            or not re.fullmatch(r"(?:/[a-zA-Z0-9._~-]+)*/?", target.path)
            or any(segment in (".", "..") for segment in target.path.split("/"))
        ):
            raise ValueError
    except (AttributeError, TypeError, ValueError) as error:
        raise ValueError("Use a public HTTPS OpenAI-compatible base URL.") from error
    return target


class PublicHTTPSConnection(http.client.HTTPSConnection):
    def connect(self):
        results = socket.getaddrinfo(self.host, 443, type=socket.SOCK_STREAM)
        addresses = list(dict.fromkeys(record[4][0] for record in results))
        if not addresses:
            raise OSError("Upstream has no addresses.")
        for address in addresses:
            ip = ipaddress.ip_address(address)
            if not ip.is_global or ip.is_multicast or getattr(ip, "ipv4_mapped", None):
                raise OSError("Upstream resolved to a nonpublic address.")
        last = None
        for address in addresses[:4]:
            try:
                raw = socket.create_connection((address, 443), timeout=8)
            except OSError as error:
                last = error
                continue
            try:
                self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
                self.sock.settimeout(self.timeout)
                return
            except OSError:
                raw.close()
                raise
        raise OSError("Could not connect to upstream.") from last


def chat_payload(body, model):
    if not isinstance(body, dict) or not isinstance(body.get("messages"), list):
        raise ValueError("A chat messages array is required.")
    messages = body["messages"]
    if not 1 <= len(messages) <= 100:
        raise ValueError("Supply between 1 and 100 messages.")
    parsed = []
    for message in messages:
        if not isinstance(message, dict) or message.get("role") not in {"system", "user", "assistant", "developer"}:
            raise ValueError("Only standard text chat roles are supported.")
        if not isinstance(message.get("content"), str):
            raise ValueError("Only text messages are supported.")
        parsed.append({"role": message["role"], "content": message["content"]})
    if sum(len(m["content"].encode()) for m in parsed) > (12000 if MODE == "testing" else 64000):
        raise ValueError("The prompt is larger than this route's limit.")
    limit = body.get("max_completion_tokens", body.get("max_tokens", 128 if MODE == "testing" else 512))
    if type(limit) is not int or not 1 <= limit <= (256 if MODE == "testing" else 2048):
        raise ValueError("Requested output exceeds this route's token limit.")
    stream = body.get("stream", False)
    if type(stream) is not bool:
        raise ValueError("stream must be boolean.")
    payload = {"model": model, "messages": parsed, "max_tokens": limit, "stream": stream}
    if stream:
        payload["stream_options"] = {"include_usage": True}
    return payload


def public_completion(output, model):
    """Keep the text chat contract and discard upstream billing metadata."""
    def fields(data, names, expected):
        if not isinstance(data, dict):
            return {}
        return {name: data[name] for name in names if name in data and type(data[name]) in expected}

    result = fields(output, ("id", "object", "system_fingerprint", "service_tier"), (str, type(None)))
    result.update(fields(output, ("created",), (int,)))
    result["model"] = model
    choices = output.get("choices")
    if isinstance(choices, list):
        result["choices"] = []
        for choice in choices:
            if not isinstance(choice, dict):
                continue
            public_choice = fields(choice, ("index",), (int,))
            public_choice.update(fields(choice, ("finish_reason",), (str, type(None))))
            for name in ("message", "delta"):
                if isinstance(choice.get(name), dict):
                    public_choice[name] = fields(
                        choice[name], ("role", "content", "refusal", "reasoning_content"), (str, type(None)),
                    )
            result["choices"].append(public_choice)
    if "usage" in output:
        usage = output["usage"]
        if isinstance(usage, dict):
            public_usage = fields(usage, ("prompt_tokens", "completion_tokens", "total_tokens",
                                          "prompt_cache_hit_tokens", "prompt_cache_miss_tokens"), (int,))
            for name, counts in (
                ("prompt_tokens_details", ("cached_tokens", "audio_tokens")),
                ("completion_tokens_details", ("reasoning_tokens", "audio_tokens", "accepted_prediction_tokens",
                                               "rejected_prediction_tokens")),
            ):
                if isinstance(usage.get(name), dict):
                    public_usage[name] = fields(usage[name], counts, (int,))
            result["usage"] = public_usage
        elif usage is None:
            result["usage"] = None
    return result


def wallet_cost(provider, prompt, cached, completion, prefix):
    return (
        (prompt - cached) * provider[f"{prefix}_input"]
        + cached * provider[f"{prefix}_cached"]
        + completion * provider[f"{prefix}_output"]
    ) / MILLION


def record(provider, usage):
    measured = False
    prompt = completion = cached = 0
    if isinstance(usage, dict):
        prompt = usage.get("prompt_tokens")
        completion = usage.get("completion_tokens")
        detail = usage.get("prompt_tokens_details") or {}
        cached = detail.get("cached_tokens", usage.get("prompt_cache_hit_tokens", 0)) if isinstance(detail, dict) else 0
        measured = all(type(v) is int and 0 <= v < 100_000_000 for v in (prompt, completion, cached)) and cached <= prompt
        if not measured:
            prompt = completion = cached = 0
    with transaction() as db:
        db.execute(
            """INSERT INTO flashops.provider_usage
               (provider_slug,mode,model,kind,prompt_tokens,cached_tokens,completion_tokens,measured,estimated_wholesale_usd,list_retail_usd)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
            (
                provider["slug"], MODE, provider["model"], provider["kind"], prompt, cached, completion, measured,
                Decimal(0) if provider["kind"] == "fixture" else wallet_cost(provider, prompt, cached, completion, "wholesale"),
                wallet_cost(provider, prompt, cached, completion, "retail"),
            ),
        )


def provider_result(slug, value):
    with transaction() as db:
        db.execute(
            "UPDATE flashops.provider SET last_result=%s,last_checked_at=now() WHERE slug=%s",
            (value, slug),
        )


def fixture(provider, stream, attempt):
    usage = {"prompt_tokens": 32, "completion_tokens": 8, "total_tokens": 40, "prompt_tokens_details": {"cached_tokens": 0}}
    common = {"id": "chatcmpl-fixture-" + uuid4().hex, "created": int(time.time()), "model": provider["model"]}
    text = "FlashAPI fixture response. No upstream provider was called."
    record(provider, usage)
    finance.finish_request(attempt, usage)
    provider_result(provider["slug"], "fixture-ok")
    if stream:
        chunks = (
            dict(common, object="chat.completion.chunk", choices=[{"index": 0, "delta": {"role": "assistant", "content": text}, "finish_reason": None}]),
            dict(common, object="chat.completion.chunk", choices=[{"index": 0, "delta": {}, "finish_reason": "stop"}]),
            dict(common, object="chat.completion.chunk", choices=[], usage=usage),
        )
        return Response(
            "".join("data: " + json.dumps(chunk) + "\n\n" for chunk in chunks) + "data: [DONE]\n\n",
            content_type="text/event-stream", headers={"X-Oneapi-Request-Id": attempt[0]},
        )
    response = jsonify(dict(
        common, object="chat.completion", usage=usage,
        choices=[{"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": "stop"}],
    ))
    response.headers["X-Oneapi-Request-Id"] = attempt[0]
    return response


def relay(slug, body, cipher):
    with transaction() as db:
        provider = db.execute(
            "SELECT * FROM flashops.provider WHERE slug=%s FOR UPDATE", (slug,)
        ).fetchone()
        if not provider or not provider["pricing_applied"] or body.get("model") != provider["model"]:
            abort(404, "Model routing or pricing has not been applied.")
        payload = chat_payload(body, provider["upstream_model"])
        if provider["kind"] == "openai":
            if MODE == "commercial":
                gate = db.execute("SELECT commercial_enabled AND install_mode='commercial' AS commercial_enabled FROM flashops.launch_gate").fetchone()
                if not gate["commercial_enabled"] or not provider["commercial_reference"]:
                    abort(403, "Commercial authorization is closed.")
            reserved = db.execute(
                """UPDATE flashops.provider SET requests_remaining=requests_remaining-1
                   WHERE slug=%s AND secret IS NOT NULL AND requests_remaining>0
                   AND allow_until>now() AND approval_reference IS NOT NULL RETURNING slug""",
                (slug,),
            ).fetchone()
            if not reserved:
                abort(403, "No active approval for upstream spending.")
        attempt = finance.begin_request(db, provider, MODE)
    if provider["kind"] == "fixture":
        if MODE != "testing":
            abort(403, "The simulated model is private to testing mode.")
        return fixture(provider, payload["stream"], attempt)

    target = origin(provider["base_url"])
    conn = PublicHTTPSConnection(target.hostname, timeout=35, context=ssl.create_default_context())
    upstream_id = None
    stream_ready = False
    usage = None
    try:
        conn.request(
            "POST", target.path.rstrip("/") + "/chat/completions", body=json.dumps(payload).encode(),
            headers={
                "Authorization": "Bearer " + cipher.decrypt(bytes(provider["secret"])).decode(),
                "Content-Type": "application/json",
                "Accept": "text/event-stream" if payload["stream"] else "application/json",
            },
        )
        upstream = conn.getresponse()
        upstream_id = upstream.getheader("x-request-id")
        if upstream.status != 200:
            provider_result(slug, f"upstream-http-{upstream.status}")
            abort(502, "Upstream rejected the request.")
        provider_result(slug, "upstream-connected")
        if not payload["stream"]:
            raw = upstream.read(1_048_577)
            if len(raw) > 1_048_576:
                abort(502, "Upstream response exceeded the size limit.")
            output = json.loads(raw)
            if not isinstance(output, dict):
                abort(502, "The provider returned an invalid response.")
            upstream_id = upstream_id or output.get("id")
            usage = output.get("usage")
            record(provider, usage)
            result = jsonify(public_completion(output, provider["model"]))
            result.headers["X-Oneapi-Request-Id"] = attempt[0]
            return result
        if "text/event-stream" not in upstream.getheader("Content-Type", ""):
            abort(502, "The provider did not return a chat stream.")
        stream_ready = True
    except (OSError, ValueError, http.client.HTTPException):
        provider_result(slug, "upstream-error")
        abort(502, "Upstream response could not be served.")
    finally:
        if not stream_ready:
            conn.close()
            finance.finish_request(attempt, usage, upstream_id, failed=usage is None)

    def stream_lines():
        usage = None
        upstream_identifier = upstream_id
        remaining = 2_097_152
        deadline = time.monotonic() + 70
        try:
            while remaining > 0 and time.monotonic() < deadline:
                line = upstream.readline(min(65536, remaining) + 1)
                if not line or len(line) > min(65536, remaining):
                    break
                remaining -= len(line)
                if not line.startswith(b"data:"):
                    continue
                raw = line[5:].strip()
                if raw == b"[DONE]":
                    yield b"data: [DONE]\n\n"
                    break
                try:
                    event = json.loads(raw)
                except ValueError:
                    continue
                if not isinstance(event, dict):
                    continue
                upstream_identifier = upstream_identifier or event.get("id")
                if isinstance(event.get("usage"), dict):
                    usage = event["usage"]
                public_event = public_completion(event, provider["model"])
                yield b"data: " + json.dumps(public_event).encode() + b"\n\n"
        finally:
            conn.close()
            finance.finish_request(attempt, usage, upstream_identifier)
            record(provider, usage)

    return Response(stream_lines(), content_type="text/event-stream", headers={"X-Oneapi-Request-Id": attempt[0]})
