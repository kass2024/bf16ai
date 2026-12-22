"""Narrow, budgeted OpenAI-compatible upstream forwarding."""
from decimal import Decimal, InvalidOperation
import hashlib
import http.client
import ipaddress
import json
import math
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
ROLE = re.compile(r"[a-z_]{1,32}")
NAME = re.compile(r"[a-zA-Z0-9_-]{1,128}")
FILE_ID = re.compile(r"file-api-[A-Za-z0-9_-]{1,120}")
DATA_IMAGE = re.compile(r"data:image/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]{16,}")
DATA_ANY = re.compile(r"data:[a-z0-9.+-]+/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]{16,}")
MAX_MESSAGES = 200
MAX_TOOL_CALLS = 64
MAX_IMAGES = 8
MAX_IMAGE_CHARS = 1_500_000
MAX_PROMPT_BYTES = 2_000_000
MAX_OUTPUT_TOKENS = 4096 if MODE == "testing" else 65536
DEFAULT_OUTPUT_TOKENS = 512 if MODE == "testing" else 4096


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


def _message_content(content, state, allow_images=False, allow_files=False):
    if isinstance(content, str):
        state["bytes"] += len(content.encode())
        return content
    if not isinstance(content, list) or not 1 <= len(content) <= 64:
        raise ValueError("Message content must be a string or a list of content blocks.")
    parsed = []
    for block in content:
        if not isinstance(block, dict):
            raise ValueError("Each content block must be an object.")
        kind = block.get("type")
        if kind == "text":
            text = block.get("text")
            if not isinstance(text, str) or len(text.encode()) > 200_000:
                raise ValueError("Text content must be a string of reasonable size.")
            state["bytes"] += len(text.encode())
            parsed.append({"type": "text", "text": text})
        elif kind == "image_url" and allow_images:
            image = block.get("image_url")
            if not isinstance(image, dict) or not isinstance(image.get("url"), str):
                raise ValueError("Each image_url block needs an image URL.")
            url = image["url"]
            if url.startswith("data:"):
                if len(url) > MAX_IMAGE_CHARS or not DATA_IMAGE.fullmatch(url):
                    raise ValueError("Use a PNG, JPEG, GIF or WebP base64 image up to 1.5 MB.")
            else:
                target = urlsplit(url)
                if len(url) > 8192 or target.scheme not in {"http", "https"} or not target.hostname:
                    raise ValueError("Use an http(s) image URL or a base64 image data URL.")
            state["images"] += 1
            if state["images"] > MAX_IMAGES:
                raise ValueError("Send at most eight images per request.")
            state["bytes"] += len(url)
            item = {"type": "image_url", "image_url": {"url": url}}
            detail = image.get("detail")
            if detail is not None:
                if detail not in {"low", "high", "original", "auto"}:
                    raise ValueError("Image detail must be low, high, original or auto.")
                item["image_url"]["detail"] = detail
            parsed.append(item)
        elif kind == "file" and allow_files:
            source = block.get("file") if isinstance(block.get("file"), dict) else block
            file_id, file_data, filename = source.get("file_id"), source.get("file_data"), source.get("filename")
            if bool(file_id) == bool(file_data):
                raise ValueError("Each file block needs exactly one of file_id or file_data.")
            item = {"type": "file"}
            if file_id is not None:
                if not isinstance(file_id, str) or not FILE_ID.fullmatch(file_id):
                    raise ValueError("Enter a valid uploaded file_id.")
                item["file_id"] = file_id
            else:
                if not isinstance(file_data, str) or len(file_data) > MAX_IMAGE_CHARS or not DATA_ANY.fullmatch(file_data):
                    raise ValueError("Use a base64 data URL for file_data.")
                item["file_data"] = file_data
                state["bytes"] += len(file_data)
            state["files"] += 1
            if state["files"] > MAX_IMAGES:
                raise ValueError("Send at most eight files per request.")
            if filename is not None:
                if not isinstance(filename, str) or not 1 <= len(filename) <= 200:
                    raise ValueError("Each file block accepts a short filename.")
                item["filename"] = filename
            parsed.append(item)
        else:
            raise ValueError("Unsupported content block type for this message.")
    return parsed


def _tool_call(call, state):
    if not isinstance(call, dict) or call.get("type") != "function":
        raise ValueError("Each tool call must be a function call.")
    call_id, function = call.get("id"), call.get("function")
    if not isinstance(call_id, str) or not NAME.fullmatch(call_id) or not isinstance(function, dict):
        raise ValueError("Each tool call needs an id and a function.")
    name, arguments = function.get("name"), function.get("arguments")
    if not isinstance(name, str) or not NAME.fullmatch(name) or not isinstance(arguments, str) or len(arguments.encode()) > 200_000:
        raise ValueError("Each tool call needs a function name and arguments string.")
    state["bytes"] += len(arguments.encode())
    return {"id": call_id, "type": "function", "function": {"name": name, "arguments": arguments}}


def _message(message, state):
    if not isinstance(message, dict):
        raise ValueError("Each message must be an object.")
    role = message.get("role")
    if role not in {"system", "developer", "user", "assistant", "tool", "latest_reminder"}:
        raise ValueError("Only standard text chat roles are supported.")
    parsed = {"role": role}
    if role == "assistant":
        content = message.get("content")
        parsed["content"] = None if content is None else _message_content(content, state)
        reasoning = message.get("reasoning_content")
        if reasoning is not None:
            if not isinstance(reasoning, str) or len(reasoning.encode()) > 200_000:
                raise ValueError("reasoning_content must be a string of reasonable size.")
            state["bytes"] += len(reasoning.encode())
            parsed["reasoning_content"] = reasoning
        calls = message.get("tool_calls")
        if calls is not None:
            if not isinstance(calls, list) or len(calls) > MAX_TOOL_CALLS:
                raise ValueError("A message can carry at most 64 tool calls.")
            parsed["tool_calls"] = [_tool_call(call, state) for call in calls]
        if "prefix" in message:
            if type(message["prefix"]) is not bool:
                raise ValueError("prefix must be boolean.")
            if message["prefix"]:
                parsed["prefix"] = True
    elif role == "tool":
        call_id = message.get("tool_call_id")
        if not isinstance(call_id, str) or not NAME.fullmatch(call_id):
            raise ValueError("Each tool message needs a tool_call_id.")
        parsed["tool_call_id"] = call_id
        parsed["content"] = _message_content(message.get("content"), state)
    elif role == "user":
        parsed["content"] = _message_content(message.get("content"), state, allow_images=True, allow_files=True)
    else:
        parsed["content"] = _message_content(message.get("content"), state)
    name = message.get("name")
    if name is not None:
        if not isinstance(name, str) or not NAME.fullmatch(name):
            raise ValueError("Message names use letters, digits, underscores and hyphens.")
        parsed["name"] = name
    return parsed


def _tool(tool, state):
    if not isinstance(tool, dict):
        raise ValueError("Each tool must be an object.")
    kind = tool.get("type")
    if kind == "function":
        function = tool.get("function")
        if not isinstance(function, dict):
            raise ValueError("Function tools need a function object.")
        name, description, parameters, strict = (
            function.get("name"), function.get("description"), function.get("parameters"), function.get("strict"),
        )
        if not isinstance(name, str) or not NAME.fullmatch(name):
            raise ValueError("Function tool names use letters, digits, underscores and hyphens.")
        parsed = {"type": "function", "function": {"name": name}}
        if description is not None:
            if not isinstance(description, str) or len(description.encode()) > 20_000:
                raise ValueError("Tool descriptions must be short strings.")
            state["bytes"] += len(description.encode())
            parsed["function"]["description"] = description
        if parameters is not None:
            if not isinstance(parameters, dict) or len(json.dumps(parameters, separators=(",", ":"))) > 100_000:
                raise ValueError("Tool parameters must be a JSON schema object up to 100 KB.")
            parsed["function"]["parameters"] = parameters
        if strict is not None:
            if not isinstance(strict, bool):
                raise ValueError("Tool strict mode must be boolean.")
            parsed["function"]["strict"] = strict
        return parsed
    if kind in {"deepseek_web_search", "deepseek_read_url"}:
        if len(json.dumps(tool, separators=(",", ":"))) > 10_000:
            raise ValueError("Web tool definitions are too large.")
        return tool
    raise ValueError("Tools must be functions or DeepSeek web tools.")


def _number(value, low, high, name):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not low <= value <= high:
        raise ValueError(f"{name} must be between {low} and {high}.")
    return value


def chat_payload(body, model, hash_user=False):
    if not isinstance(body, dict) or not isinstance(body.get("messages"), list):
        raise ValueError("A chat messages array is required.")
    messages = body["messages"]
    if not 1 <= len(messages) <= MAX_MESSAGES:
        raise ValueError("Supply between 1 and 200 messages.")
    state = {"bytes": 0, "images": 0, "files": 0}
    parsed = [_message(message, state) for message in messages]
    if state["bytes"] > MAX_PROMPT_BYTES:
        raise ValueError("The prompt is larger than this route's limit.")

    payload = {"model": model, "messages": parsed}
    limit = body.get("max_completion_tokens", body.get("max_tokens"))
    if limit is None:
        limit = DEFAULT_OUTPUT_TOKENS
    if type(limit) is not int or not 1 <= limit <= MAX_OUTPUT_TOKENS:
        raise ValueError("Requested output exceeds this route's token limit.")
    stream = body.get("stream", False)
    if type(stream) is not bool:
        raise ValueError("stream must be boolean.")
    payload["max_tokens"] = limit
    payload["stream"] = stream
    if stream:
        payload["stream_options"] = {"include_usage": True}

    thinking = body.get("thinking")
    if thinking is not None:
        if not isinstance(thinking, dict) or thinking.get("type") not in {"enabled", "disabled"}:
            raise ValueError("thinking must be an object with type enabled or disabled.")
        payload["thinking"] = {"type": thinking["type"]}
    effort = body.get("reasoning_effort")
    if effort is not None:
        if not isinstance(effort, str) or effort not in {"off", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"}:
            raise ValueError("reasoning_effort must be off, none, low, medium, high, xhigh or max.")
        payload["reasoning_effort"] = effort
    if body.get("temperature") is not None:
        payload["temperature"] = _number(body["temperature"], 0, 2, "temperature")
    if body.get("top_p") is not None:
        payload["top_p"] = _number(body["top_p"], 0, 1, "top_p")
    if body.get("top_p") == 0:
        raise ValueError("top_p must be greater than 0.")

    response_format = body.get("response_format")
    if response_format is not None:
        if not isinstance(response_format, dict) or response_format.get("type") not in {"text", "json_object", "json_schema"}:
            raise ValueError("response_format must be text, json_object or json_schema.")
        if response_format["type"] == "json_schema":
            schema = response_format.get("json_schema")
            if not isinstance(schema, dict) or len(json.dumps(schema, separators=(",", ":"))) > 100_000:
                raise ValueError("json_schema response_format needs a JSON schema object up to 100 KB.")
            payload["response_format"] = {"type": "json_schema", "json_schema": schema}
        else:
            payload["response_format"] = {"type": response_format["type"]}
    stop = body.get("stop")
    if stop is not None:
        stops = [stop] if isinstance(stop, str) else stop
        if not isinstance(stops, list) or not 1 <= len(stops) <= 16 or any(
            not isinstance(item, str) or not 1 <= len(item.encode()) <= 512 for item in stops
        ):
            raise ValueError("stop must be a string or up to 16 short strings.")
        payload["stop"] = stops if isinstance(stop, list) else stop
    tools = body.get("tools")
    if tools is not None:
        if not isinstance(tools, list) or len(tools) > MAX_TOOL_CALLS:
            raise ValueError("Provide at most 64 tools.")
        payload["tools"] = [_tool(tool, state) for tool in tools]
    choice = body.get("tool_choice")
    if choice is not None:
        if isinstance(choice, str):
            if choice not in {"none", "auto", "required"}:
                raise ValueError("tool_choice must be none, auto, required or a named function.")
            payload["tool_choice"] = choice
        elif isinstance(choice, dict) and choice.get("type") == "function" and isinstance(choice.get("function"), dict):
            name = choice["function"].get("name")
            if not isinstance(name, str) or not NAME.fullmatch(name):
                raise ValueError("Named tool_choice needs a valid function name.")
            payload["tool_choice"] = {"type": "function", "function": {"name": name}}
        else:
            raise ValueError("tool_choice must be none, auto, required or a named function.")
    logprobs = body.get("logprobs")
    if logprobs is not None:
        if type(logprobs) is not bool:
            raise ValueError("logprobs must be boolean.")
        payload["logprobs"] = logprobs
    top_logprobs = body.get("top_logprobs")
    if top_logprobs is not None:
        if type(top_logprobs) is not int or not 0 <= top_logprobs <= 20 or payload.get("logprobs") is not True:
            raise ValueError("top_logprobs needs logprobs set to true and a value from 0 to 20.")
        payload["top_logprobs"] = top_logprobs
    safety = body.get("safety_check")
    if safety is not None:
        if not isinstance(safety, dict) or safety.get("level") not in {"low", "high"}:
            raise ValueError("safety_check must set level to low or high.")
        payload["safety_check"] = {"level": safety["level"]}
    title = body.get("title")
    if title is not None:
        if not isinstance(title, dict) or type(title.get("enabled")) is not bool:
            raise ValueError("title must be an object with a boolean enabled field.")
        payload["title"] = {"enabled": title["enabled"]}
    user_id = body.get("user_id")
    if user_id is not None:
        if not isinstance(user_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{0,512}", user_id):
            raise ValueError("user_id may contain up to 512 ASCII letters, digits, underscores and hyphens.")
        payload["user_id"] = user_id
    if hash_user:
        end_user = body.get("user", user_id)
        if end_user is not None:
            if not isinstance(end_user, str) or not 1 <= len(end_user) <= 512 or any(ord(char) < 32 for char in end_user):
                raise ValueError("user must be a short printable identifier.")
            payload["user"] = hashlib.sha256(end_user.encode()).hexdigest()[:32]
    return payload


def _public_value(value, depth=0):
    if depth > 8:
        return None
    if value is None or type(value) in (str, bool, int, float):
        return value
    if isinstance(value, list):
        return [_public_value(item, depth + 1) for item in value[:200]]
    if isinstance(value, dict):
        return {str(key): _public_value(item, depth + 1) for key, item in list(value.items())[:200]}
    return None


def _public_tool_call(item):
    if not isinstance(item, dict):
        return None
    result = {}
    for key in ("id", "type"):
        if isinstance(item.get(key), str):
            result[key] = item[key]
    function = item.get("function")
    if isinstance(function, dict):
        result["function"] = {key: function[key] for key in ("name", "arguments") if isinstance(function.get(key), str)}
    return result or None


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
            if isinstance(choice.get("logprobs"), dict):
                public_choice["logprobs"] = _public_value(choice["logprobs"])
            for name in ("message", "delta"):
                if isinstance(choice.get(name), dict):
                    message = fields(
                        choice[name], ("role", "content", "reasoning_content", "refusal", "title"), (str, type(None)),
                    )
                    calls = choice[name].get("tool_calls")
                    if isinstance(calls, list):
                        cleaned = [call for call in (_public_tool_call(item) for item in calls) if call]
                        if cleaned:
                            message["tool_calls"] = cleaned
                    for key in ("annotations", "server_tool_calls"):
                        if isinstance(choice[name].get(key), list):
                            message[key] = _public_value(choice[name][key])
                    public_choice[name] = message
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
    reported_cost = None
    if isinstance(usage, dict):
        prompt = usage.get("prompt_tokens")
        completion = usage.get("completion_tokens")
        detail = usage.get("prompt_tokens_details") or {}
        cached = detail.get("cached_tokens", usage.get("prompt_cache_hit_tokens", 0)) if isinstance(detail, dict) else 0
        measured = all(type(v) is int and 0 <= v < 100_000_000 for v in (prompt, completion, cached)) and cached <= prompt
        if not measured:
            prompt = completion = cached = 0
        raw_cost = usage.get("cost_usd")
        if raw_cost is not None and not isinstance(raw_cost, bool):
            try:
                candidate = Decimal(str(raw_cost))
                if candidate.is_finite() and Decimal(0) <= candidate < Decimal("1000000"):
                    reported_cost = candidate
            except InvalidOperation:
                reported_cost = None
    with transaction() as db:
        db.execute(
            """INSERT INTO flashops.provider_usage
               (provider_slug,mode,model,kind,prompt_tokens,cached_tokens,completion_tokens,measured,estimated_wholesale_usd,list_retail_usd)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
            (
                provider["slug"], MODE, provider["model"], provider["kind"], prompt, cached, completion, measured,
                Decimal(0) if provider["kind"] == "fixture" else (
                    reported_cost if reported_cost is not None
                    else wallet_cost(provider, prompt, cached, completion, "wholesale")
                ),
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
    text = "Bf16Tech fixture response. No upstream provider was called."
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


def upstream_requirement(provider, payload, low_balance):
    messages = payload.get("messages") if isinstance(payload, dict) else []
    prompt_bytes = len(json.dumps(messages, separators=(",", ":")).encode())
    prompt_tokens = max(1, (prompt_bytes + 3) // 4)
    max_output = int(payload.get("max_tokens") or 0) if isinstance(payload, dict) else 0
    estimated = (
        Decimal(prompt_tokens) * Decimal(provider["wholesale_input"] or 0)
        + Decimal(max_output) * Decimal(provider["wholesale_output"] or 0)
    ) / MILLION
    return max(estimated, Decimal(low_balance or 0))


def relay(slug, body, cipher):
    balance_error = None
    with transaction() as db:
        provider = db.execute(
            "SELECT * FROM flashops.provider WHERE slug=%s FOR UPDATE", (slug,)
        ).fetchone()
        if not provider or not provider["pricing_applied"] or body.get("model") != provider["model"]:
            abort(404, "Model routing or pricing has not been applied.")
        bf16_route = "api.bf16.ai" in (provider["base_url"] or "")
        include_cost = False
        if bf16_route:
            bf16_row = db.execute("SELECT include_cost FROM flashops.bf16_settings WHERE singleton").fetchone()
            include_cost = bool(bf16_row and bf16_row["include_cost"])
        payload = chat_payload(body, provider["upstream_model"], hash_user=bf16_route)
        if provider["kind"] == "openai":
            if MODE == "commercial":
                gate = db.execute(
                    "SELECT commercial_enabled AND install_mode='commercial' AS commercial_enabled FROM flashops.launch_gate"
                ).fetchone()
                if not gate["commercial_enabled"] or not provider["commercial_reference"] or not provider["secret"]:
                    abort(403, "Commercial authorization is closed.")
            else:
                reserved = db.execute(
                    """UPDATE flashops.provider SET requests_remaining=requests_remaining-1
                       WHERE slug=%s AND secret IS NOT NULL AND requests_remaining>0
                       AND allow_until>now() AND approval_reference IS NOT NULL RETURNING slug""",
                    (slug,),
                ).fetchone()
                if not reserved:
                    abort(403, "No active approval for upstream spending.")
            balance = db.execute(
                """SELECT currency,total_balance,available,check_result,checked_at,
                          (checked_at IS NULL OR checked_at < now()-interval '30 minutes') AS stale
                   FROM flashops.upstream_balance WHERE provider_slug=%s""",
                (slug,),
            ).fetchone()
            threshold_row = db.execute(
                "SELECT low_balance_usd FROM flashops.finance_settings LIMIT 1"
            ).fetchone()
            low_balance = threshold_row["low_balance_usd"] if threshold_row else Decimal(0)
            required = upstream_requirement(provider, payload, low_balance)
            if (not balance or balance["check_result"] != "ok" or not balance["available"]
                    or balance["currency"] != "USD" or balance["total_balance"] is None or balance["stale"]):
                balance_error = (
                    "Upstream provider balance could not be verified. "
                    "This key cannot use this model until the provider account balance is available."
                )
            elif Decimal(balance["total_balance"]) < required:
                balance_error = (
                    "Upstream provider balance is insufficient for this request. "
                    "This key cannot use this model until the upstream provider account is topped up."
                )
        if not balance_error:
            attempt = finance.begin_request(db, provider, MODE)
    if balance_error:
        provider_result(slug, "balance-insufficient")
        abort(503, balance_error)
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
        upstream_headers = {
            "Authorization": "Bearer " + cipher.decrypt(bytes(provider["secret"])).decode(),
            "Content-Type": "application/json",
            "Accept": "text/event-stream" if payload["stream"] else "application/json",
        }
        if include_cost:
            upstream_headers["X-BF16-Include-Cost"] = "true"
        conn.request(
            "POST", target.path.rstrip("/") + "/chat/completions", body=json.dumps(payload).encode(),
            headers=upstream_headers,
        )
        upstream = conn.getresponse()
        upstream_id = upstream.getheader("x-request-id")
        if upstream.status != 200:
            provider_result(slug, f"upstream-http-{upstream.status}")
            abort(502, "Upstream rejected the request.")
        provider_result(slug, "upstream-connected")
        if not payload["stream"]:
            raw = upstream.read(4_194_305)
            if len(raw) > 4_194_304:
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
        remaining = 8_388_608
        deadline = time.monotonic() + 90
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
