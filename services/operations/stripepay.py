"""Stripe Checkout card payments for global customer wallet credit."""
import hashlib
import hmac
import json
import re
import ssl
import time
import urllib.parse

import providers
from store import audit, transaction

PUBLISHABLE_KEY = re.compile(r"pk_(test|live)_[A-Za-z0-9]{10,250}")
SECRET_KEY = re.compile(r"(sk|rk)_(test|live)_[A-Za-z0-9]{10,250}")
WEBHOOK_SECRET = re.compile(r"whsec_[A-Za-z0-9]{10,250}")
EVENT_TOLERANCE_SECONDS = 300
WEBHOOK_PATH = "/flashapi/api/stripe/webhook"


class StripeError(RuntimeError):
    pass


def ready(db):
    """Return whether card payments are configured and the per-unit price in USD cents."""
    row = db.execute(
        """SELECT enabled AND secret_encrypted IS NOT NULL AND webhook_secret_encrypted IS NOT NULL AS ready,
                  unit_amount_minor FROM flashops.stripe_settings WHERE singleton"""
    ).fetchone()
    return bool(row and row["ready"]), (int(row["unit_amount_minor"]) if row else 100)


def load(db, cipher):
    row = db.execute("SELECT * FROM flashops.stripe_settings WHERE singleton").fetchone()
    if not row:
        return {"enabled": False, "publishable_key": "", "secret_key": "", "webhook_secret": "", "unit_amount_minor": 100}

    def decrypt(value):
        return cipher.decrypt(bytes(value)).decode() if value else ""

    return {
        "enabled": bool(row["enabled"]),
        "publishable_key": row["publishable_key"] or "",
        "secret_key": decrypt(row["secret_encrypted"]),
        "webhook_secret": decrypt(row["webhook_secret_encrypted"]),
        "unit_amount_minor": int(row["unit_amount_minor"]),
    }


def _api(settings, method, path, params=None):
    secret = settings.get("secret_key") or ""
    if not secret:
        raise StripeError("Stripe is not configured.")
    body = urllib.parse.urlencode(params or {}).encode() if params is not None else None
    connection = providers.PublicHTTPSConnection("api.stripe.com", timeout=30, context=ssl.create_default_context())
    try:
        headers = {"Authorization": "Bearer " + secret, "Accept": "application/json", "User-Agent": "FlashAPI-Operations"}
        if body is not None:
            headers["Content-Type"] = "application/x-www-form-urlencoded"
        connection.request(method, path, body=body, headers=headers)
        response = connection.getresponse()
        raw = response.read(200_000)
        status = response.status
    except (OSError, ValueError) as error:
        raise StripeError("Stripe could not be reached.") from error
    finally:
        connection.close()
    try:
        payload = json.loads(raw)
    except ValueError as error:
        raise StripeError("Stripe returned an invalid response.") from error
    if status != 200 or not isinstance(payload, dict):
        message = payload.get("error", {}).get("message") if isinstance(payload, dict) and isinstance(payload.get("error"), dict) else None
        raise StripeError(message or "Stripe rejected the request.")
    return payload


def save(actor, data, cipher):
    if not isinstance(data, dict):
        raise ValueError("Enter the Stripe card payment settings.")
    enabled = data.get("enabled")
    publishable = data.get("publishable_key")
    secret = data.get("secret_key")
    webhook = data.get("webhook_secret")
    unit = data.get("unit_amount_minor", 100)
    if type(enabled) is not bool:
        raise ValueError("Choose whether card payments are enabled.")
    if not isinstance(publishable, str) or not PUBLISHABLE_KEY.fullmatch(publishable.strip()):
        raise ValueError("Enter a valid Stripe publishable key (pk_test_ or pk_live_).")
    publishable = publishable.strip()
    for name, value in (("secret key", secret), ("webhook signing secret", webhook)):
        if value is not None and not isinstance(value, str):
            raise ValueError(f"Enter a valid Stripe {name}.")
    secret = (secret or "").strip()
    webhook = (webhook or "").strip()
    if secret and not SECRET_KEY.fullmatch(secret):
        raise ValueError("Enter a valid Stripe secret key (sk_test_, sk_live_, rk_test_ or rk_live_).")
    if webhook and not WEBHOOK_SECRET.fullmatch(webhook):
        raise ValueError("Enter the Stripe webhook signing secret (whsec_…).")
    if type(unit) is not int or not 50 <= unit <= 100000:
        raise ValueError("Enter the price in USD cents for one credit unit (50 to 100000).")
    with transaction() as db:
        row = db.execute("SELECT * FROM flashops.stripe_settings WHERE singleton FOR UPDATE").fetchone()
        existing_secret = cipher.decrypt(bytes(row["secret_encrypted"])).decode() if row and row["secret_encrypted"] else ""
        existing_webhook = cipher.decrypt(bytes(row["webhook_secret_encrypted"])).decode() if row and row["webhook_secret_encrypted"] else ""
        candidate = {
            "enabled": enabled,
            "publishable_key": publishable,
            "secret_key": secret or existing_secret,
            "webhook_secret": webhook or existing_webhook,
            "unit_amount_minor": unit,
        }
        if enabled:
            if not candidate["secret_key"]:
                raise ValueError("Enter the Stripe secret key before enabling card payments.")
            if not candidate["webhook_secret"]:
                raise ValueError("Enter the Stripe webhook signing secret before enabling card payments.")
            try:
                account = _api(candidate, "GET", "/v1/account")
            except StripeError as error:
                raise ValueError(f"Stripe rejected the secret key: {error}") from error
            if not str(account.get("id", "")).startswith("acct_"):
                raise ValueError("Stripe did not confirm the secret key.")
        db.execute(
            """UPDATE flashops.stripe_settings SET enabled=%s, publishable_key=%s, secret_encrypted=%s,
               webhook_secret_encrypted=%s, unit_amount_minor=%s, changed_at=now(), changed_by=%s WHERE singleton""",
            (enabled, publishable,
             cipher.encrypt(candidate["secret_key"].encode()) if candidate["secret_key"] else None,
             cipher.encrypt(candidate["webhook_secret"].encode()) if candidate["webhook_secret"] else None,
             unit, actor),
        )
        audit(db, "payment.stripe_settings_saved", actor, "stripe", str(enabled))
    return {"enabled": enabled, "ready": enabled and bool(candidate["secret_key"]) and bool(candidate["webhook_secret"])}


def create_checkout(settings, order, email, origin):
    order_id = str(order["order_id"])
    units = int(order["wallet_units"])
    base = origin.rstrip("/") + "/flashapi/wallet"
    params = {
        "mode": "payment",
        "success_url": base + "?stripe=success&order=" + order_id,
        "cancel_url": base + "?stripe=cancel&order=" + order_id,
        "client_reference_id": order_id,
        "line_items[0][price_data][currency]": "usd",
        "line_items[0][price_data][product_data][name]": "Bf16Tech prepaid credit",
        "line_items[0][price_data][product_data][description]": f"USD {units} prepaid API credit",
        "line_items[0][price_data][unit_amount]": str(int(settings["unit_amount_minor"])),
        "line_items[0][quantity]": str(units),
        "metadata[order_id]": order_id,
        "metadata[user_id]": str(order["user_id"]),
        "metadata[wallet_units]": str(units),
    }
    if isinstance(email, str) and email:
        params["customer_email"] = email
    session = _api(settings, "POST", "/v1/checkout/sessions", params)
    if not isinstance(session.get("id"), str) or not isinstance(session.get("url"), str):
        raise StripeError("Stripe returned an incomplete checkout session.")
    return session


def retrieve_session(settings, session_id):
    if not isinstance(session_id, str) or not re.fullmatch(r"cs_(test|live)_[A-Za-z0-9]{10,250}", session_id):
        raise StripeError("The Stripe checkout session identifier is invalid.")
    return _api(settings, "GET", "/v1/checkout/sessions/" + session_id)


def verify_webhook(payload, header, secret, now=None):
    if not secret or not header or not isinstance(payload, (bytes, bytearray)):
        return None
    parts = {}
    for item in header.split(","):
        key, _, value = item.strip().partition("=")
        parts.setdefault(key, []).append(value)
    stamps = parts.get("t") or []
    signatures = parts.get("v1") or []
    if len(stamps) != 1 or not signatures:
        return None
    try:
        timestamp = int(stamps[0])
    except ValueError:
        return None
    moment = int(now if now is not None else time.time())
    if abs(moment - timestamp) > EVENT_TOLERANCE_SECONDS:
        return None
    expected = hmac.new(secret.encode(), str(timestamp).encode() + b"." + bytes(payload), hashlib.sha256).hexdigest()
    if not any(hmac.compare_digest(expected, signature) for signature in signatures):
        return None
    try:
        event = json.loads(bytes(payload))
    except (TypeError, ValueError):
        return None
    return event if isinstance(event, dict) else None


def receipt_for(session_id):
    digest = hashlib.sha256(session_id.encode()).hexdigest()[:16].upper()
    return "ST" + digest, ("Stripe Checkout " + session_id)[:110]


def public_summary(row, ready_value):
    return {
        "enabled": bool(row["enabled"]) if row else False,
        "ready": bool(ready_value),
        "publishable_key": (row["publishable_key"] if row else "") or "",
        "has_secret": bool(row and row["secret_encrypted"]),
        "has_webhook": bool(row and row["webhook_secret_encrypted"]),
        "unit_amount_minor": int(row["unit_amount_minor"]) if row else 100,
        "webhook_url": "https://bf16.tech" + WEBHOOK_PATH,
    }
