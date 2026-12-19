"""Customer console: published models, wallet usage and API key lifecycle."""
from datetime import datetime, timezone
from decimal import Decimal
import os
import time

import finance
import gateway
from finance_math import QUOTA_PER_USD, decimal_value
from providers import MODE, MODEL_ID
from store import audit, transaction

KEY_NAME_MAX = 40
MAX_KEY_USD = Decimal("10000")


def price_text(value):
    text = format(value, "f")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return text or "0"


def money_text(value, places):
    return format(value.quantize(places), "f")


def wallet_rate(db):
    configured = finance.wallet_rate(db)
    if configured and configured["kes_per_usd"] > 0:
        return configured["kes_per_usd"]
    raw = os.environ.get("OPS_WALLET_KES_RATE") or ("150" if MODE == "testing" else "0")
    try:
        rate = Decimal(raw)
    except (ArithmeticError, ValueError):
        return None
    return rate if rate.is_finite() and 0 < rate <= 10000 else None


def published_models(db):
    rows = db.execute(
        """SELECT display_name,model,kind,retail_input,retail_cached,retail_output
           FROM flashops.provider WHERE pricing_applied=true ORDER BY display_name,slug"""
    ).fetchall()
    return [
        {
            "display_name": row["display_name"],
            "model": row["model"],
            "simulated": row["kind"] == "fixture",
            "input": price_text(row["retail_input"]),
            "cached": price_text(row["retail_cached"]),
            "output": price_text(row["retail_output"]),
        }
        for row in rows
    ]


def catalog(db):
    rate = wallet_rate(db)
    return {
        "models": published_models(db),
        "kes_per_usd": money_text(rate, Decimal("0.0001")) if rate is not None else None,
    }


def _usage_window(db, user_id, since):
    row = db.execute(
        """SELECT count(*) AS requests,
                  coalesce(sum(l.quota),0) AS quota,
                  coalesce(sum(r.input_tokens),0) AS input_tokens,
                  coalesce(sum(r.cached_tokens),0) AS cached_tokens,
                  coalesce(sum(r.output_tokens),0) AS output_tokens,
                  count(*) FILTER (WHERE r.outcome='measured') AS measured_requests
           FROM public.logs l
           LEFT JOIN flashops.request_finance r
             ON r.correlation=l.upstream_request_id AND r.channel_id=l.channel_id AND r.mode=%s
           WHERE l.type=2 AND l.user_id=%s AND l.created_at>=%s""",
        (MODE, user_id, since),
    ).fetchone()
    quota = int(row["quota"] or 0)
    return {
        "requests": int(row["requests"] or 0),
        "quota": quota,
        "spend_usd": money_text(Decimal(quota) / QUOTA_PER_USD, Decimal("0.000001")),
        "input_tokens": int(row["input_tokens"] or 0),
        "cached_tokens": int(row["cached_tokens"] or 0),
        "output_tokens": int(row["output_tokens"] or 0),
        "measured_requests": int(row["measured_requests"] or 0),
    }


def _maybe_int(value):
    return None if value is None else int(value)


def usage(db, user_id, now=None):
    moment = int(now if now is not None else time.time())
    windows = {
        name: _usage_window(db, user_id, moment - seconds)
        for name, seconds in (("24h", 86400), ("7d", 7 * 86400), ("30d", 30 * 86400))
    }
    since = moment - 30 * 86400
    models = db.execute(
        """SELECT l.model_name, count(*) AS requests, coalesce(sum(l.quota),0) AS quota,
                  coalesce(sum(r.input_tokens),0) AS input_tokens,
                  coalesce(sum(r.cached_tokens),0) AS cached_tokens,
                  coalesce(sum(r.output_tokens),0) AS output_tokens
           FROM public.logs l
           LEFT JOIN flashops.request_finance r
             ON r.correlation=l.upstream_request_id AND r.channel_id=l.channel_id AND r.mode=%s
           WHERE l.type=2 AND l.user_id=%s AND l.created_at>=%s
           GROUP BY l.model_name
           ORDER BY sum(l.quota) DESC, count(*) DESC, l.model_name
           LIMIT 20""",
        (MODE, user_id, since),
    ).fetchall()
    recent = db.execute(
        """SELECT l.id, l.created_at, l.model_name, l.quota, l.token_id, l.request_id,
                  r.input_tokens, r.cached_tokens, r.output_tokens, r.outcome
           FROM public.logs l
           LEFT JOIN flashops.request_finance r
             ON r.correlation=l.upstream_request_id AND r.channel_id=l.channel_id AND r.mode=%s
           WHERE l.type=2 AND l.user_id=%s
           ORDER BY l.created_at DESC, l.id DESC
           LIMIT 50""",
        (MODE, user_id),
    ).fetchall()
    model_rows = []
    for row in models:
        quota = int(row["quota"] or 0)
        model_rows.append({
            "model": row["model_name"] or "Unknown",
            "requests": int(row["requests"] or 0),
            "quota": quota,
            "spend_usd": money_text(Decimal(quota) / QUOTA_PER_USD, Decimal("0.000001")),
            "input_tokens": int(row["input_tokens"] or 0),
            "cached_tokens": int(row["cached_tokens"] or 0),
            "output_tokens": int(row["output_tokens"] or 0),
        })
    recent_rows = []
    for row in recent:
        created = int(row["created_at"] or 0)
        stamp = datetime.fromtimestamp(created, timezone.utc).isoformat().replace("+00:00", "Z")
        quota = int(row["quota"] or 0)
        recent_rows.append({
            "id": int(row["id"]),
            "created_at": stamp,
            "model": row["model_name"] or "Unknown",
            "token_id": _maybe_int(row["token_id"]),
            "request_id": row["request_id"] or None,
            "quota": quota,
            "spend_usd": money_text(Decimal(quota) / QUOTA_PER_USD, Decimal("0.000001")),
            "input_tokens": _maybe_int(row["input_tokens"]),
            "cached_tokens": _maybe_int(row["cached_tokens"]),
            "output_tokens": _maybe_int(row["output_tokens"]),
            "outcome": row["outcome"],
        })
    return {"windows": windows, "models": model_rows, "recent": recent_rows}


def overview(db, user):
    quota = int(user.get("quota") or 0)
    balance = max(quota, 0)
    usd = Decimal(balance) / QUOTA_PER_USD
    rate = wallet_rate(db)
    return {
        "username": user.get("username"),
        "balance": {
            "quota": quota,
            "usd": money_text(usd, Decimal("0.000001")),
            "kes": money_text(usd * rate, Decimal("0.01")) if rate is not None else None,
            "kes_per_usd": money_text(rate, Decimal("0.0001")) if rate is not None else None,
        },
        "usage": usage(db, int(user["id"])),
        "catalog": published_models(db),
    }


def _int_field(token, name):
    value = token.get(name)
    if type(value) is int:
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return 0


def token_view(token):
    if not isinstance(token, dict):
        return None
    name = token.get("name")
    limits = token.get("model_limits")
    return {
        "id": _int_field(token, "id"),
        "name": name if isinstance(name, str) else "",
        "status": _int_field(token, "status"),
        "remain_quota": _int_field(token, "remain_quota"),
        "used_quota": _int_field(token, "used_quota"),
        "unlimited_quota": token.get("unlimited_quota") is True,
        "expired_time": _int_field(token, "expired_time"),
        "created_time": _int_field(token, "created_time"),
        "accessed_time": _int_field(token, "accessed_time"),
        "model_limits_enabled": token.get("model_limits_enabled") is True,
        "model_limits": limits if isinstance(limits, str) else "",
    }


def _gateway_items(identity):
    data = gateway.api("/api/token/?p=1&page_size=100", identity=identity)
    items = data.get("items") if isinstance(data, dict) else None
    if not isinstance(items, list):
        raise gateway.GatewayError("The gateway did not return the customer API keys.")
    return items


def list_keys(identity):
    result = [view for view in (token_view(item) for item in _gateway_items(identity)) if view is not None]
    result.sort(key=lambda item: item["id"], reverse=True)
    return result


def key_request(data, published, now=None):
    if not isinstance(data, dict):
        raise ValueError("Enter the API key details.")
    name = data.get("name")
    if not isinstance(name, str):
        raise ValueError("Enter a name for the API key.")
    name = name.strip()
    if not 1 <= len(name) <= KEY_NAME_MAX or not all(32 <= ord(char) < 127 for char in name):
        raise ValueError("Use 1 to 40 printable characters for the API key name.")
    unlimited = data.get("unlimited_quota")
    if type(unlimited) is not bool:
        raise ValueError("Choose whether the key has a spending limit.")
    if unlimited:
        remain = 0
    else:
        limit = decimal_value(data.get("limit_usd"), minimum=Decimal("0.01"), maximum=MAX_KEY_USD,
                              scale=Decimal("0.01"))
        remain = int(limit * QUOTA_PER_USD)
    days = data.get("expires_in_days", 0)
    if type(days) is not int or not 0 <= days <= 3650:
        raise ValueError("Choose an expiry from 0 to 3650 days.")
    moment = int(now if now is not None else time.time())
    expired = -1 if days == 0 else moment + days * 86400
    raw_models = data.get("models", [])
    if raw_models is None:
        raw_models = []
    if not isinstance(raw_models, list) or len(raw_models) > 100:
        raise ValueError("Select allowed models from the published catalog.")
    available = {row["model"] for row in published}
    chosen = []
    for model in raw_models:
        if not isinstance(model, str) or not MODEL_ID.fullmatch(model) or model not in available:
            raise ValueError("Choose allowed models from the published catalog.")
        if model not in chosen:
            chosen.append(model)
    return {
        "name": name,
        "remain_quota": remain,
        "unlimited_quota": unlimited,
        "expired_time": expired,
        "model_limits_enabled": bool(chosen),
        "model_limits": ",".join(chosen) if chosen else "",
    }


def create_key(identity, actor, data):
    with transaction() as db:
        available = published_models(db)
    body = key_request(data, available)
    before = {item["id"] for item in list_keys(identity)}
    created = gateway.api("/api/token/", identity=identity, body=body)
    items = list_keys(identity)
    candidates = [item for item in items if item["name"] == body["name"] and item["id"] not in before]
    if candidates:
        key = candidates[0]
    elif isinstance(created, dict) and "id" in created:
        key = token_view(created)
        if key is None or key["id"] <= 0:
            raise gateway.GatewayError("The gateway returned an invalid API key record.")
    else:
        raise gateway.GatewayError("The new API key could not be identified in the gateway.")
    with transaction() as db:
        audit(db, "customer.key_created", actor, str(key["id"]), body["name"])
    return key


def reveal_key(identity, actor, token_id):
    if token_id <= 0:
        raise ValueError("Choose a valid API key.")
    result = gateway.api(f"/api/token/{token_id}/key", identity=identity, body={})
    key = result.get("key") if isinstance(result, dict) else None
    if not isinstance(key, str) or not key:
        raise gateway.GatewayError("The gateway did not return the API key.")
    if not key.startswith("sk-"):
        key = "sk-" + key
    with transaction() as db:
        audit(db, "customer.key_revealed", actor, str(token_id))
    return {"id": token_id, "key": key}


def revoke_key(identity, actor, token_id):
    if token_id <= 0:
        raise ValueError("Choose a valid API key.")
    gateway.api(f"/api/token/{token_id}", identity=identity, method="DELETE")
    with transaction() as db:
        audit(db, "customer.key_revoked", actor, str(token_id))
    return {"id": token_id, "revoked": True}
