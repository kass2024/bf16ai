"""MTM MoMo (MTN Mobile Money) settings and MoPay gateway integration."""
from decimal import Decimal, InvalidOperation, ROUND_CEILING
import hashlib
import json
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from flask import abort
from psycopg.types.json import Jsonb

from providers import MODE
from store import audit, transaction

LOGO_URL = "/flashapi/assets/mtm-momo.svg"
TOKEN_CACHE = {}
TOKEN_LOCK = threading.Lock()


class MomoError(RuntimeError):
    pass


def _base_url(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Enter the MoMo API base URL.")
    raw = value.strip().rstrip("/")
    target = urllib.parse.urlsplit(raw)
    if (target.scheme not in {"http", "https"} or not target.hostname or target.username
            or target.password or target.query or target.fragment or len(raw) > 300):
        raise ValueError("Enter a valid http(s) MoMo API base URL.")
    return raw


def normalize_phone(value):
    if not isinstance(value, str):
        raise ValueError("Enter a valid MTM MoMo number in 2507XXXXXXXX format.")
    digits = re.sub(r"\D+", "", value)
    if digits.startswith("250") and len(digits) >= 12:
        digits = digits[:12]
    elif digits.startswith("0") and len(digits) >= 10:
        digits = "250" + digits[1:10]
    elif len(digits) == 9 and digits.startswith("7"):
        digits = "250" + digits
    if not re.fullmatch(r"2507[0-9]{8}", digits):
        raise ValueError("Enter a valid MTM MoMo number in 2507XXXXXXXX format.")
    return digits


def _small_text(value, name, minimum=0, maximum=120):
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise ValueError(f"Enter a valid {name}.")
    value = " ".join(value.split())
    if not minimum <= len(value) <= maximum or any(ord(char) < 32 for char in value):
        raise ValueError(f"Enter a valid {name}.")
    return value


def _rate(value):
    if isinstance(value, bool):
        raise ValueError("Enter a valid RWF per USD rate.")
    try:
        number = Decimal(str(value))
        if not number.is_finite() or not Decimal("0.0001") <= number <= Decimal(100000):
            raise ValueError
        return number.quantize(Decimal("0.0001"))
    except (InvalidOperation, ValueError) as error:
        raise ValueError("Enter a valid RWF per USD rate.") from error


def _decrypt(row, column, cipher):
    return cipher.decrypt(bytes(row[column])).decode() if row and row[column] else ""


def load(db, cipher):
    row = db.execute("SELECT * FROM flashops.momo_settings WHERE singleton").fetchone()
    if not row:
        return {
            "enabled": False, "server_base_url": "http://41.186.14.66:443", "account_id": "",
            "auth_key": "", "bearer_token": "", "relay_token": "", "category": "BIZAO", "receiver_account_no": "",
            "currency": "RWF", "country_code": "rw", "mno": "mtn", "rwf_per_usd": Decimal(1500),
            "payment_title": "Bf16Tech prepaid credit",
            "payment_details": "Authorized customer wallet top up",
        }
    return {
        "enabled": bool(row["enabled"]),
        "server_base_url": row["server_base_url"],
        "account_id": row["account_id"],
        "auth_key": _decrypt(row, "auth_key_encrypted", cipher),
        "bearer_token": _decrypt(row, "bearer_token_encrypted", cipher),
        "relay_token": _decrypt(row, "relay_token_encrypted", cipher),
        "category": row["category"],
        "receiver_account_no": row["receiver_account_no"],
        "currency": row["currency"],
        "country_code": row["country_code"],
        "mno": row["mno"],
        "rwf_per_usd": Decimal(row["rwf_per_usd"]),
        "payment_title": row["payment_title"],
        "payment_details": row["payment_details"],
    }


def ready(db):
    row = db.execute("SELECT * FROM flashops.momo_settings WHERE singleton").fetchone()
    if not row:
        return False, None
    configured = bool(
        row["enabled"] and row["server_base_url"] and row["account_id"]
        and row["receiver_account_no"] and Decimal(row["rwf_per_usd"]) > 0
        and (row["auth_key_encrypted"] or row["bearer_token_encrypted"])
    )
    return configured, row


def public_summary(db):
    row = db.execute("SELECT * FROM flashops.momo_settings WHERE singleton").fetchone()
    ready_value, _row = ready(db)
    return {
        "enabled": bool(row and row["enabled"]),
        "ready": bool(ready_value),
        "server_base_url": row["server_base_url"] if row else "",
        "account_id": row["account_id"] if row else "",
        "category": row["category"] if row else "BIZAO",
        "receiver_account_no": row["receiver_account_no"] if row else "",
        "currency": row["currency"] if row else "RWF",
        "country_code": row["country_code"] if row else "rw",
        "mno": row["mno"] if row else "mtn",
        "rwf_per_usd": format(row["rwf_per_usd"], "f") if row else "1500.0000",
        "payment_title": row["payment_title"] if row else "",
        "payment_details": row["payment_details"] if row else "",
        "has_auth_key": bool(row and row["auth_key_encrypted"]),
        "has_bearer_token": bool(row and row["bearer_token_encrypted"]),
        "has_relay_token": bool(row and row["relay_token_encrypted"]),
        "logo_url": LOGO_URL,
    }


def save(actor, data, cipher):
    if not isinstance(data, dict):
        raise ValueError("Enter the MTM MoMo settings.")
    enabled = data.get("enabled")
    if type(enabled) is not bool:
        raise ValueError("Choose whether MTM MoMo payments are enabled.")
    base_url = _base_url(data.get("server_base_url"))
    account_id = _small_text(data.get("account_id"), "account ID", 0, 120)
    category = _small_text(data.get("category") or "BIZAO", "category", 1, 30).upper()
    if not re.fullmatch(r"[A-Z0-9_-]{1,30}", category):
        raise ValueError("Enter a valid MoMo category.")
    receiver_raw = data.get("receiver_account_no")
    receiver = normalize_phone(receiver_raw) if isinstance(receiver_raw, str) and receiver_raw.strip() else ""
    rwf_rate = _rate(data.get("rwf_per_usd"))
    country = _small_text(data.get("country_code") or "rw", "country code", 2, 4).lower()
    mno = _small_text(data.get("mno") or "mtn", "mobile network", 2, 20).lower()
    title = _small_text(data.get("payment_title") or "Bf16Tech prepaid credit", "payment title", 1, 80)
    details = _small_text(data.get("payment_details") or "Authorized customer wallet top up",
                          "payment details", 1, 120)
    auth_key = data.get("auth_key")
    bearer_token = data.get("bearer_token")
    relay_token = data.get("relay_token")
    if auth_key is None:
        auth_key = ""
    if bearer_token is None:
        bearer_token = ""
    if relay_token is None:
        relay_token = ""
    if not isinstance(auth_key, str) or not isinstance(bearer_token, str) or not isinstance(relay_token, str):
        raise ValueError("Enter valid MoMo credentials.")
    auth_key = auth_key.strip()
    bearer_token = bearer_token.strip()
    relay_token = relay_token.strip()
    if auth_key and (len(auth_key) > 1000 or re.search(r"[\r\n]", auth_key)):
        raise ValueError("Enter a valid MoMo auth key.")
    if bearer_token and (len(bearer_token) > 2000 or re.search(r"[\r\n]", bearer_token)):
        raise ValueError("Enter a valid MoMo bearer token.")
    if relay_token and (len(relay_token) > 200 or re.search(r"[\r\n]", relay_token)):
        raise ValueError("Enter a valid MoMo relay token.")
    with transaction() as db:
        row = db.execute("SELECT * FROM flashops.momo_settings WHERE singleton FOR UPDATE").fetchone()
        existing_auth = _decrypt(row, "auth_key_encrypted", cipher)
        existing_bearer = _decrypt(row, "bearer_token_encrypted", cipher)
        existing_relay = _decrypt(row, "relay_token_encrypted", cipher) if row and "relay_token_encrypted" in row else ""
        candidate_auth = auth_key or existing_auth
        candidate_bearer = bearer_token or existing_bearer
        candidate_relay = relay_token or existing_relay
        if enabled and not (candidate_auth or candidate_bearer):
            raise ValueError("Enter the MoMo auth key or bearer token before enabling MTM MoMo.")
        if enabled and (not account_id or not receiver):
            raise ValueError("Enter the MoMo account ID and receiver number before enabling MTM MoMo.")
        db.execute(
            """UPDATE flashops.momo_settings SET enabled=%s,server_base_url=%s,account_id=%s,
               auth_key_encrypted=%s,bearer_token_encrypted=%s,relay_token_encrypted=%s,category=%s,
               receiver_account_no=%s,currency='RWF',country_code=%s,mno=%s,rwf_per_usd=%s,
               payment_title=%s,payment_details=%s,changed_at=now(),changed_by=%s WHERE singleton""",
            (enabled, base_url, account_id,
             cipher.encrypt(candidate_auth.encode()) if candidate_auth else None,
             cipher.encrypt(candidate_bearer.encode()) if candidate_bearer else None,
             cipher.encrypt(candidate_relay.encode()) if candidate_relay else None,
             category, receiver, country, mno, rwf_rate, title, details, actor),
        )
        audit(db, "payment.momo_settings_saved", actor, "momo", str(enabled))
        return public_summary(db)


def _http(method, url, headers, body=None, timeout=25):
    request = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, response.read(300_000)
    except urllib.error.HTTPError as error:
        return error.code, error.read(300_000)
    except (OSError, ValueError) as error:
        raise MomoError("The MoMo gateway could not be reached.") from error


def _headers(settings, authorization):
    headers = {
        "Authorization": authorization, "Content-Type": "application/json; charset=UTF-8",
        "Accept": "application/json", "category": settings["category"],
        "User-Agent": "FlashAPI-Operations",
    }
    if settings.get("relay_token"):
        headers["X-Mopay-Proxy-Token"] = settings["relay_token"]
    return headers


def _authorization(settings):
    if settings.get("bearer_token"):
        token = settings["bearer_token"]
        return token if token.lower().startswith("bearer ") else "Bearer " + token
    auth_key = settings.get("auth_key") or ""
    if not auth_key:
        raise MomoError("The MoMo auth key is not configured.")
    fingerprint = hashlib.sha256((settings["server_base_url"] + "|" + settings["account_id"] + "|" + auth_key).encode()).hexdigest()
    now = time.time()
    with TOKEN_LOCK:
        cached = TOKEN_CACHE.get(fingerprint)
        if cached and now < cached["expires_at"]:
            return cached["value"]
    basic = auth_key[6:].strip() if auth_key.lower().startswith("basic ") else auth_key
    value = auth_key
    expires_at = now + 300
    try:
        token_headers = {
            "Authorization": "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json", "User-Agent": "FlashAPI-Operations",
        }
        if settings.get("relay_token"):
            token_headers["X-Mopay-Proxy-Token"] = settings["relay_token"]
        status, raw = _http(
            "POST", settings["server_base_url"].rstrip("/") + "/token",
            token_headers, b"grant_type=client_credentials", timeout=15,
        )
        if 200 <= status < 300:
            body = json.loads(raw)
            token = body.get("access_token") if isinstance(body, dict) else None
            if isinstance(token, str) and token:
                value = token if token.lower().startswith("bearer ") else "Bearer " + token
                expires_at = now + max(60, int(body.get("expires_in") or 3600))
    except (MomoError, ValueError, TypeError):
        pass
    with TOKEN_LOCK:
        TOKEN_CACHE[fingerprint] = {"value": value, "expires_at": expires_at}
    return value


def _parse_json(raw):
    try:
        value = json.loads(raw)
    except (TypeError, ValueError):
        return None
    return value if isinstance(value, dict) else None


def _status_text(body):
    if not isinstance(body, dict):
        return ""
    for key in ("statusDesc", "status_desc", "status", "transactionStatus", "state", "payment_status", "txnStatus", "momoStatus"):
        value = body.get(key)
        if value is not None and str(value).strip():
            return str(value).strip()
    data = body.get("data")
    if isinstance(data, dict):
        for key in ("statusDesc", "status_desc", "status", "transactionStatus", "state", "payment_status", "txnStatus", "momoStatus"):
            value = data.get(key)
            if value is not None and str(value).strip():
                return str(value).strip()
    return ""


def classify(body):
    text = _status_text(body).lower()
    if text:
        pending = ("pending", "processing", "initiated", "queued", "waiting", "inprogress", "in_progress", "submitted", "ongoing")
        failed = ("fail", "reject", "cancel", "timeout", "expired", "declined", "error", "target_authorization")
        success = ("success", "successful", "succeeded", "completed", "paid", "approved")
        if any(word in text for word in pending):
            return "pending"
        if any(word in text for word in failed) and "success" not in text:
            return "failed"
        if text in success or any(word in text for word in success):
            return "success"
    if isinstance(body, dict):
        if str(body.get("resultCode", "")) == "0":
            return "success"
        for key in ("status", "code", "resultCode"):
            value = str(body.get(key, "")).strip()
            if value.isdigit() and int(value) >= 400:
                return "failed"
    return "pending"


def _error_message(body, raw):
    if isinstance(body, dict):
        for key in ("message", "error", "statusDesc", "detail"):
            value = body.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()[:300]
        error = body.get("error")
        if isinstance(error, dict) and isinstance(error.get("message"), str):
            return error["message"][:300]
    text = (raw or b"").decode(errors="replace").strip()
    return text[:300] if text else "The MoMo gateway rejected the request."


def receipt_for(transaction_id, momo_reference=""):
    reference = re.sub(r"[^A-Za-z0-9]", "", str(momo_reference or "")).upper()
    if len(reference) >= 8:
        return reference[:20]
    return "MO" + hashlib.sha256(str(transaction_id).encode()).hexdigest()[:16].upper()


def initiate(order_id, customer, phone, cipher):
    from payments import uuid_arg
    oid = uuid_arg(order_id)
    try:
        normalized = normalize_phone(phone)
    except ValueError as error:
        abort(400, str(error))
    with transaction() as db:
        settings = load(db, cipher)
        ready_value, _row = ready(db)
        if not ready_value:
            abort(403, "MTM MoMo payments are not configured yet.")
        try:
            receiver = normalize_phone(settings["receiver_account_no"])
        except ValueError:
            abort(409, "Set a valid receiver MoMo number in the admin dashboard first.")
        if normalized == receiver:
            abort(409, "Enter the paying MoMo number, not the receiver number.")
        order = db.execute(
            """SELECT * FROM flashops.payment_order
               WHERE order_id=%s AND user_id=%s AND mode=%s AND method='momo' FOR UPDATE""",
            (oid, customer, MODE),
        ).fetchone()
        if not order:
            abort(409, "This order is not available for MTM MoMo.")
        if order["state"] in {"initiating", "review"} and order["momo_transaction_id"]:
            return {
                "order_id": str(oid), "state": order["state"],
                "transaction_id": order["momo_transaction_id"],
                "momo_reference": order["momo_reference"], "reused": True,
            }
        if order["state"] != "pending":
            abort(409, "Only a pending order can start an MTM MoMo payment.")
        if order["currency"] != "RWF" or order["kes_minor"] <= 0 or order["kes_minor"] % 100:
            abort(409, "This order was created at a different MoMo price. Create a new order.")
        amount = int(order["kes_minor"] // 100)
        transaction_id = "FLASHAPI_" + oid.hex.upper()[:20] + "_" + str(int(time.time()))
        db.execute(
            """UPDATE flashops.payment_order SET state='initiating',momo_transaction_id=%s,
               momo_phone=%s,momo_reference=NULL,observation=%s WHERE order_id=%s""",
            (transaction_id, normalized,
             Jsonb({"stage": "initiate", "transaction_id": transaction_id, "phone": normalized,
                    "amount_rwf": amount, "currency": settings["currency"]}), oid),
        )
        audit(db, "payment.momo_initiated", customer, str(oid), transaction_id)
    payload = {
        "transactionId": transaction_id,
        "account_no": normalized,
        "title": settings["payment_title"],
        "details": settings["payment_details"],
        "payment_type": "momo",
        "amount": amount,
        "currency": settings["currency"],
        "message": "FLASHAPI_PAYMENT",
        "transfers": [{
            "transactionId": transaction_id + "_T",
            "account_no": receiver,
            "payment_type": "momo",
            "amount": amount,
            "currency": settings["currency"],
            "message": "FLASHAPI_RECEIVER_TRANSFER",
        }],
    }
    try:
        authorization = _authorization(settings)
        status_code, raw = _http(
            "POST", settings["server_base_url"].rstrip("/") + "/api/v1/payment",
            _headers(settings, authorization), json.dumps(payload).encode(), timeout=30,
        )
    except MomoError:
        with transaction() as db:
            db.execute(
                """UPDATE flashops.payment_order SET state='review',observation=%s WHERE order_id=%s""",
                (Jsonb({"stage": "uncertain", "transaction_id": transaction_id, "phone": normalized,
                        "amount_rwf": amount, "error": "timeout_or_network"}), oid),
            )
        abort(502, "MoMo delivery is uncertain. Refresh the order status before trying again.")
    body = _parse_json(raw)
    failed = status_code < 200 or status_code >= 300
    if not failed and isinstance(body, dict):
        if body.get("message") and not (body.get("momoRef") or body.get("statusDesc") or body.get("transactionId")):
            failed = True
    if failed:
        message = _error_message(body, raw)
        with transaction() as db:
            db.execute(
                """UPDATE flashops.payment_order SET state='failed',observation=%s WHERE order_id=%s""",
                (Jsonb({"stage": "failed", "transaction_id": transaction_id, "http": status_code,
                        "response": body, "error": message}), oid),
            )
            audit(db, "payment.momo_failed", customer, str(oid), message[:120])
        abort(502, message)
    momo_reference = ""
    if isinstance(body, dict):
        for key in ("momoRef", "momo_ref", "momo_ref_number", "momoReference", "reference"):
            value = body.get(key)
            if isinstance(value, (str, int)) and str(value).strip():
                momo_reference = str(value).strip()
                break
    status_text = _status_text(body) or "PENDING"
    with transaction() as db:
        db.execute(
            """UPDATE flashops.payment_order SET state='review',momo_reference=%s,observation=%s
               WHERE order_id=%s""",
            (momo_reference or None,
             Jsonb({"stage": "pending", "transaction_id": transaction_id, "phone": normalized,
                    "amount_rwf": amount, "momo_reference": momo_reference, "status": status_text,
                    "http": status_code, "response": body}), oid),
        )
        audit(db, "payment.momo_prompt_sent", customer, str(oid), transaction_id)
    return {
        "order_id": str(oid), "state": "review", "transaction_id": transaction_id,
        "momo_reference": momo_reference, "amount_rwf": amount,
        "currency": settings["currency"], "status": status_text,
    }


def transaction_status(settings, transaction_id):
    authorization = _authorization(settings)
    headers = _headers(settings, authorization)
    headers.pop("Content-Type", None)
    status_code, raw = _http(
        "GET", settings["server_base_url"].rstrip("/") + "/api/v1/momo/transactionstatus/"
        + urllib.parse.quote(transaction_id, safe=""), headers, None, timeout=20,
    )
    return status_code, _parse_json(raw), raw


def sync_order(order_id, customer, cipher, admin_identity):
    from payments import uuid_arg, settle
    oid = uuid_arg(order_id)
    with transaction() as db:
        order = db.execute(
            """SELECT * FROM flashops.payment_order
               WHERE order_id=%s AND user_id=%s AND mode=%s AND method='momo'""",
            (oid, customer, MODE),
        ).fetchone()
        if not order:
            abort(404, "MTM MoMo order was not found.")
        if order["state"] in {"credited", "refunded"}:
            return {"order_id": str(oid), "state": order["state"], "receipt": order["receipt"],
                    "momo_reference": order["momo_reference"]}
        transaction_id = order["momo_transaction_id"]
        previous_state = order["state"]
        if not transaction_id:
            return {"order_id": str(oid), "state": order["state"], "momo_reference": order["momo_reference"]}
        ready_value, _row = ready(db)
        settings = load(db, cipher)
    if not ready_value:
        abort(503, "MTM MoMo payments are not configured.")
    try:
        status_code, body, raw = transaction_status(settings, transaction_id)
    except MomoError:
        if previous_state == "initiating":
            with transaction() as db:
                db.execute("UPDATE flashops.payment_order SET state='review' WHERE order_id=%s AND state='initiating'", (oid,))
        return {"order_id": str(oid), "state": previous_state, "momo_reference": ""}
    if status_code < 200 or status_code >= 300:
        return {"order_id": str(oid), "state": previous_state, "momo_reference": ""}
    verdict = classify(body)
    momo_reference = ""
    if isinstance(body, dict):
        for key in ("momoRef", "momo_ref", "momo_ref_number", "momoReference", "reference"):
            value = body.get(key)
            if isinstance(value, (str, int)) and str(value).strip():
                momo_reference = str(value).strip()
                break
    status_text = _status_text(body) or verdict
    with transaction() as db:
        row = db.execute(
            "SELECT state,momo_reference,observation FROM flashops.payment_order WHERE order_id=%s FOR UPDATE",
            (oid,),
        ).fetchone()
        observation = row["observation"] if isinstance(row["observation"], dict) else {}
        observation.update({"stage": verdict, "transaction_id": transaction_id, "status": status_text,
                            "momo_reference": momo_reference or row["momo_reference"], "http": status_code,
                            "response": body})
        if verdict == "success":
            db.execute(
                """UPDATE flashops.payment_order SET state='review',momo_reference=COALESCE(%s,momo_reference),
                   observation=%s WHERE order_id=%s""",
                (momo_reference or None, Jsonb(observation), oid),
            )
        elif verdict == "failed":
            db.execute(
                """UPDATE flashops.payment_order SET state='failed',momo_reference=COALESCE(%s,momo_reference),
                   observation=%s WHERE order_id=%s""",
                (momo_reference or None, Jsonb(observation), oid),
            )
            audit(db, "payment.momo_failed", customer, str(oid), status_text[:120])
        else:
            db.execute(
                """UPDATE flashops.payment_order SET state=CASE WHEN state='initiating' THEN 'review' ELSE state END,
                   momo_reference=COALESCE(%s,momo_reference),observation=%s WHERE order_id=%s""",
                (momo_reference or None, Jsonb(observation), oid),
            )
    if verdict == "failed":
        return {"order_id": str(oid), "state": "failed", "momo_reference": momo_reference}
    if verdict != "success":
        return {"order_id": str(oid), "state": "review", "momo_reference": momo_reference, "status": status_text}
    receipt = receipt_for(transaction_id, momo_reference)
    evidence = ("MoPay " + transaction_id + " " + status_text)[:120]
    result = settle(oid, admin_identity, receipt, evidence)
    return {"order_id": str(oid), "state": result["state"], "receipt": result["receipt"],
            "momo_reference": momo_reference}


def sync_pending(orders, cipher, admin_identity):
    pending = [
        order for order in orders
        if order.get("method") == "momo" and order.get("state") in {"initiating", "review", "pending"}
        and order.get("momo_transaction_id")
    ]
    if not pending:
        return False
    changed = False
    for order in pending[:5]:
        try:
            result = sync_order(order["order_id"], order["user_id"], cipher, admin_identity)
            if result.get("state") != order.get("state"):
                changed = True
        except Exception:
            continue
    return changed


def quote(db, units):
    ready_value, row = ready(db)
    if not ready_value:
        return False, None
    rate = Decimal(row["rwf_per_usd"])
    amount_rwf = int((rate * Decimal(units)).to_integral_value(rounding=ROUND_CEILING))
    return True, {"amount_rwf": amount_rwf, "minor": amount_rwf * 100, "rate": rate, "currency": "RWF"}
