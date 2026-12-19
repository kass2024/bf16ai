"""M-Pesa checkout evidence and native New API wallet settlement."""
import base64
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import hashlib
import json
import os
import re
import secrets
import urllib.request
from uuid import UUID, uuid4

from flask import abort
from psycopg.types.json import Jsonb

import finance
import gateway
from providers import MODE
from store import audit, transaction

PACKAGES = (1, 5, 10)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


DARAJA = urllib.request.build_opener(NoRedirect())


def uuid_arg(value):
    try:
        return UUID(value)
    except (TypeError, ValueError, AttributeError):
        abort(404, "Payment order not found.")


def daraja(route, fields):
    prefix = "DARAJA_SANDBOX_" if MODE == "testing" else "DARAJA_LIVE_"
    base = "https://sandbox.safaricom.co.ke" if MODE == "testing" else "https://api.safaricom.co.ke"
    try:
        key, secret, shortcode, passkey = (os.environ[prefix + item] for item in (
            "CONSUMER_KEY", "CONSUMER_SECRET", "SHORTCODE", "PASSKEY",
        ))
        if not all((key, secret, shortcode, passkey)) or not shortcode.isdigit():
            raise KeyError("Daraja credentials")
    except KeyError:
        abort(503, "Daraja credentials are not configured for this environment.")
    timestamp = datetime.now(timezone(timedelta(hours=3))).strftime("%Y%m%d%H%M%S")
    auth = "Basic " + base64.b64encode(f"{key}:{secret}".encode()).decode()
    with DARAJA.open(urllib.request.Request(
        base + "/oauth/v1/generate?grant_type=client_credentials", headers={"Authorization": auth},
    ), timeout=10) as response:
        token = json.load(response)["access_token"]
    body = dict(fields, BusinessShortCode=shortcode, Timestamp=timestamp)
    body["Password"] = base64.b64encode(f"{shortcode}{passkey}{timestamp}".encode()).decode()
    if route == "initiate":
        body["PartyB"] = shortcode
        body["TransactionType"] = os.environ.get(prefix + "TRANSACTION_TYPE", "CustomerPayBillOnline")
        path = "/mpesa/stkpush/v1/processrequest"
    else:
        path = "/mpesa/stkpushquery/v1/query"
    request = urllib.request.Request(
        base + path, data=json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"},
    )
    with DARAJA.open(request, timeout=14) as response:
        return json.load(response)


def require_payment_mode(db, method):
    if MODE == "testing":
        if method == "manual":
            abort(409, "Use simulation or Daraja sandbox in testing mode.")
        if method == "daraja" and os.environ.get("DARAJA_SANDBOX_ENABLED") != "true":
            abort(403, "The Daraja sandbox is disabled.")
        return
    status = db.execute("SELECT * FROM flashops.launch_gate").fetchone()
    if (method == "simulated" or status["install_mode"] != "commercial"
            or not status["commercial_enabled"] or not status["paid_payments_enabled"]):
        abort(403, "Live payments are closed.")


def create_order(customer, units, method):
    if type(units) is not int or units not in PACKAGES or method not in {"simulated", "daraja", "manual"}:
        abort(400, "Choose an available payment package and method.")
    order_id = uuid4()
    with transaction() as db:
        require_payment_mode(db, method)
        configured = finance.wallet_rate(db)
        rate = configured["kes_per_usd"] if configured else Decimal(os.environ.get("OPS_WALLET_KES_RATE") or ("150" if MODE == "testing" else "0"))
        quote = rate * 100 * units
        if not 0 < rate <= 10000 or quote < 100 or quote != quote.to_integral_value() or (method == "daraja" and quote % 100):
            abort(409, "The configured rate cannot quote this package exactly in the payment currency.")
        minor = int(quote)
        db.execute(
            """INSERT INTO flashops.payment_order (order_id,user_id,mode,method,kes_minor,wallet_units,rate_kes_per_usd)
               VALUES (%s,%s,%s,%s,%s,%s,%s)""",
            (order_id, customer, MODE, method, minor, units, rate),
        )
        audit(db, "payment.order_created", customer, str(order_id), method)
    return {"order_id": str(order_id), "kes_minor": minor, "state": "pending"}


def initiate(order_id, customer, mobile):
    if not isinstance(mobile, str) or not re.fullmatch(r"254[17][0-9]{8}", mobile):
        abort(400, "Use the Safaricom number in 254 format.")
    order_id = uuid_arg(order_id)
    callback_base = os.environ.get("OPS_CALLBACK_ORIGIN", "")
    if callback_base != "https://bf16.tech":
        abort(503, "The verified HTTPS callback origin has not been configured.")
    callback = secrets.token_urlsafe(32)
    callback_hash = hashlib.sha256(callback.encode()).hexdigest()
    with transaction() as db:
        require_payment_mode(db, "daraja")
        order = db.execute(
            """UPDATE flashops.payment_order SET state='initiating',callback_token_hash=%s
               WHERE order_id=%s AND user_id=%s AND mode=%s AND method='daraja' AND state='pending' RETURNING *""",
            (callback_hash, order_id, customer, MODE),
        ).fetchone()
        if not order:
            abort(409, "This order is not available for initiation.")
    try:
        response = daraja("initiate", {
            "Amount": order["kes_minor"] // 100, "PartyA": mobile, "PhoneNumber": mobile,
            "CallBackURL": callback_base + "/flashapi/mpesa/callback/" + callback,
            "AccountReference": str(order_id).replace("-", "")[:12], "TransactionDesc": "FlashAPI",
        })
        checkout = response.get("CheckoutRequestID", "")
        if str(response.get("ResponseCode")) != "0" or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", checkout):
            raise ValueError("Daraja did not acknowledge checkout.")
    except (OSError, ValueError, KeyError):
        # The provider may already have accepted a timed-out checkout.
        with transaction() as db:
            db.execute("UPDATE flashops.payment_order SET state='review' WHERE order_id=%s", (order_id,))
        abort(502, "Delivery is uncertain. Review this order before requesting another prompt.")
    with transaction() as db:
        db.execute("UPDATE flashops.payment_order SET checkout_id=%s,state='review' WHERE order_id=%s", (checkout, order_id))
    return {"order_id": str(order_id), "state": "review"}


def note_callback(token, payload):
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        return
    try:
        body = payload["Body"]["stkCallback"]
        checkout = body["CheckoutRequestID"]
        status = int(body["ResultCode"])
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", checkout) or not 0 <= status < 2**31:
            return
        entries = {item["Name"]: item.get("Value") for item in body.get("CallbackMetadata", {}).get("Item", [])}
        receipt = str(entries.get("MpesaReceiptNumber") or "").upper()
        if not re.fullmatch(r"[A-Z0-9]{8,20}", receipt):
            receipt = None
        amount = entries.get("Amount")
        minor = int(Decimal(str(amount)) * 100) if isinstance(amount, (float, int)) else None
        if minor is not None and not 0 < minor <= 100_000_000:
            return
    except (KeyError, TypeError, ValueError, ArithmeticError, AttributeError):
        return
    digest = hashlib.sha256(token.encode()).hexdigest()
    with transaction() as db:
        db.execute(
            """UPDATE flashops.payment_order SET observation=%s
               WHERE callback_token_hash=%s AND method='daraja' AND mode=%s AND state IN ('initiating','review')
               AND (checkout_id=%s OR checkout_id IS NULL)
               AND (observation IS NULL OR observation->>'checkout_id'=%s)""",
            (Jsonb({"checkout_id": checkout, "result": status, "receipt": receipt, "kes_minor": minor}),
             digest, MODE, checkout, checkout),
        )


def settle(order_id, identity, receipt, evidence):
    order_id = uuid_arg(order_id)
    admin = identity[1]
    trade = "flashapi-" + order_id.hex
    with transaction() as db:
        order = db.execute(
            "SELECT * FROM flashops.payment_order WHERE order_id=%s AND mode=%s FOR UPDATE", (order_id, MODE)
        ).fetchone()
        if not order:
            abort(404, "Order was not found in this mode.")
        require_payment_mode(db, order["method"])
        simulated = order["method"] == "simulated"
        receipt = ("SIM" + order_id.hex[:16]).upper() if simulated else str(receipt or "").strip().upper()
        evidence = "operator simulation" if simulated else str(evidence or "").strip()
        if not re.fullmatch(r"[A-Z0-9]{8,20}", receipt) or not 4 <= len(evidence) <= 120:
            abort(400, "Enter a verified merchant receipt and reconciliation reference.")
        if order["state"] in {"credited", "verified"} and (receipt != order["receipt"] or evidence != order["evidence"]):
            abort(409, "The verified receipt or reconciliation reference differs.")
        if order["state"] == "credited":
            return {"state": "credited", "receipt": receipt}
        if order["state"] not in {"pending", "review", "verified"}:
            abort(409, "The order cannot be credited.")
        checkout = order["checkout_id"]
        if order["method"] == "daraja":
            observed = order["observation"] or {}
            if (not checkout or observed.get("checkout_id") != checkout or observed.get("result") != 0
                    or observed.get("receipt") != receipt or observed.get("kes_minor") != order["kes_minor"]):
                abort(409, "Daraja callback evidence does not match the order and merchant receipt.")
            if order["state"] != "verified":
                try:
                    result = daraja("query", {"CheckoutRequestID": checkout})
                except (OSError, ValueError, KeyError):
                    abort(502, "Daraja verification could not be completed.")
                if str(result.get("ResultCode")) != "0" or result.get("CheckoutRequestID") != checkout:
                    abort(409, "Daraja status has not confirmed this checkout.")
        user = db.execute(
            "SELECT role,status FROM public.users WHERE id=%s AND deleted_at IS NULL", (order["user_id"],)
        ).fetchone()
        if not user or user["role"] != 1 or user["status"] != 1:
            abort(409, "The destination must be an active customer wallet.")
        if order["state"] != "verified":
            db.execute(
                """UPDATE flashops.payment_order SET state='verified',receipt=%s,evidence=%s,verified_by=%s
                   WHERE order_id=%s""", (receipt, evidence, admin, order_id),
            )
            # The pinned native manual settlement uses whole USD quota units for this provider.
            db.execute(
                """INSERT INTO public.top_ups (user_id,amount,money,trade_no,payment_method,payment_provider,create_time,complete_time,status)
                   VALUES (%s,%s,%s,%s,%s,'flashapi',extract(epoch FROM now())::bigint,0,'pending')""",
                (order["user_id"], order["wallet_units"], order["wallet_units"], trade, order["method"]),
            )
            audit(db, "payment.verified", admin, str(order_id), evidence)
    with transaction() as db:
        previous = db.execute(
            "SELECT state FROM flashops.payment_order WHERE order_id=%s FOR UPDATE", (order_id,)
        ).fetchone()
        if previous["state"] == "credited":
            return {"state": "credited", "receipt": receipt}
        native = db.execute("SELECT status FROM public.top_ups WHERE trade_no=%s", (trade,)).fetchone()
        if native["status"] != "success":
            gateway.api("/api/user/topup/complete", identity=identity, body={"trade_no": trade})
        native = db.execute("SELECT status FROM public.top_ups WHERE trade_no=%s", (trade,)).fetchone()
        if native["status"] != "success":
            abort(502, "Native wallet settlement is pending. Retry with the same receipt.")
        db.execute("UPDATE flashops.payment_order SET state='credited',credited_at=now() WHERE order_id=%s", (order_id,))
        audit(db, "payment.credited", admin, str(order_id), receipt)
    return {"state": "credited", "receipt": receipt}


def record_refund(order_id, actor, reference):
    order_id = uuid_arg(order_id)
    if not isinstance(reference, str) or not 8 <= len(reference.strip()) <= 120:
        abort(400, "Enter the reconciled refund and wallet adjustment reference.")
    with transaction() as db:
        row = db.execute(
            """UPDATE flashops.payment_order SET state='refunded',refund_reference=%s,refunded_at=now()
               WHERE order_id=%s AND mode=%s AND state='credited' RETURNING order_id""",
            (reference.strip(), order_id, MODE),
        ).fetchone()
        if not row:
            abort(409, "Only a credited order can record a reconciled refund.")
        audit(db, "payment.refund_reconciled", actor, str(order_id), reference.strip())
    return {"state": "refunded"}
