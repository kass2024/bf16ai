"""Card (Stripe Checkout) payments with native New API wallet settlement."""
from decimal import Decimal
import re
from uuid import UUID, uuid4

from flask import abort

import gateway
import stripepay
from providers import MODE
from store import audit, transaction

PACKAGES = (1, 5, 10, 25, 50, 100)
METHODS = {"simulated", "stripe", "momo"}


def uuid_arg(value):
    if isinstance(value, UUID):
        return value
    try:
        return UUID(value)
    except (TypeError, ValueError, AttributeError):
        abort(404, "Payment order not found.")


def require_payment_mode(db, method, creating=True):
    if method not in METHODS:
        abort(400, "Choose an available payment method.")
    if MODE == "testing":
        if method == "stripe" and creating and not stripepay.ready(db)[0]:
            abort(403, "Card payments are not configured yet.")
        return
    status = db.execute("SELECT * FROM flashops.launch_gate").fetchone()
    if (method == "simulated" or status["install_mode"] != "commercial"
            or not status["commercial_enabled"] or not status["paid_payments_enabled"]):
        abort(403, "Live payments are closed.")


def create_order(customer, units, method):
    if type(units) is not int or units not in PACKAGES or method not in METHODS:
        abort(400, "Choose an available credit package and payment method.")
    order_id = uuid4()
    with transaction() as db:
        require_payment_mode(db, method)
        if method == "stripe":
            ready_value, unit = stripepay.ready(db)
            if not ready_value:
                abort(403, "Card payments are not configured yet.")
            minor, currency, rate = unit * units, "USD", Decimal(1)
        elif method == "momo":
            import momo
            ready_value, quote = momo.quote(db, units)
            if not ready_value or not quote:
                abort(403, "MTM MoMo payments are not configured yet.")
            minor, currency, rate = quote["minor"], quote["currency"], quote["rate"]
        else:
            minor, currency, rate = 100 * units, "USD", Decimal(1)
        db.execute(
            """INSERT INTO flashops.payment_order (order_id,user_id,mode,method,kes_minor,wallet_units,rate_kes_per_usd,currency)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s)""",
            (order_id, customer, MODE, method, minor, units, rate, currency),
        )
        audit(db, "payment.order_created", customer, str(order_id), method)
    return {"order_id": str(order_id), "amount_minor": minor, "currency": currency, "state": "pending"}


def stripe_checkout(order_id, customer, email, origin, cipher):
    order_id = uuid_arg(order_id)
    if origin != "https://bf16.tech":
        abort(503, "The verified HTTPS callback origin has not been configured.")
    with transaction() as db:
        order = db.execute(
            """SELECT * FROM flashops.payment_order WHERE order_id=%s AND user_id=%s AND mode=%s AND method='stripe' FOR UPDATE""",
            (order_id, customer, MODE),
        ).fetchone()
        if not order:
            abort(409, "This order is not available for card checkout.")
        if order["state"] != "pending":
            abort(409, "Only a pending order can start a card payment.")
        ready_value, unit = stripepay.ready(db)
        if not ready_value:
            abort(403, "Card payments are not configured yet.")
        if order["currency"] != "USD" or order["kes_minor"] != unit * order["wallet_units"]:
            abort(409, "This order was created at a different card price. Create a new order.")
        settings = stripepay.load(db, cipher)
    try:
        session = stripepay.create_checkout(settings, order, email, origin)
    except stripepay.StripeError as error:
        abort(502, str(error))
    with transaction() as db:
        updated = db.execute(
            """UPDATE flashops.payment_order SET stripe_session_id=%s
               WHERE order_id=%s AND state='pending' AND (stripe_session_id IS NULL OR stripe_session_id=%s) RETURNING order_id""",
            (session["id"], order_id, session["id"]),
        ).fetchone()
        if not updated:
            abort(409, "A different card checkout already started for this order.")
        audit(db, "payment.stripe_checkout_created", customer, str(order_id))
    return {"order_id": str(order_id), "session_id": session["id"], "url": session["url"], "state": "pending"}


def sync_stripe_pending(orders, cipher, admin_identity):
    """Confirm any paid pending Stripe checkouts for the listed orders (webhook fallback)."""
    pending = [
        order for order in orders
        if order.get("method") == "stripe" and order.get("state") in {"pending", "review"} and order.get("stripe_session_id")
    ]
    if not pending:
        return False
    with transaction() as db:
        ready_value, _unit = stripepay.ready(db)
        if not ready_value:
            return False
        settings = stripepay.load(db, cipher)
    changed = False
    for order in pending[:5]:
        try:
            session = stripepay.retrieve_session(settings, order["stripe_session_id"])
        except stripepay.StripeError:
            continue
        status = session.get("status")
        if session.get("payment_status") == "paid" or (status == "complete" and session.get("payment_status") == "no_payment_required"):
            try:
                fulfill_stripe(order["order_id"], order["stripe_session_id"], session.get("payment_intent") or "", admin_identity)
                changed = True
            except Exception:
                continue
        elif status == "expired":
            with transaction() as db:
                db.execute(
                    "UPDATE flashops.payment_order SET state='failed' WHERE order_id=%s AND state='pending' AND stripe_session_id=%s",
                    (order["order_id"], order["stripe_session_id"]),
                )
            changed = True
    return changed


def fulfill_stripe(order_id, session_id, payment_intent, identity):
    order_id = uuid_arg(order_id)
    receipt, evidence = stripepay.receipt_for(session_id)
    with transaction() as db:
        order = db.execute(
            "SELECT * FROM flashops.payment_order WHERE order_id=%s AND mode=%s FOR UPDATE", (order_id, MODE)
        ).fetchone()
        if not order or order["method"] != "stripe":
            abort(404, "Stripe order was not found in this mode.")
        if order["stripe_session_id"] and order["stripe_session_id"] != session_id:
            abort(409, "The Stripe checkout session does not match this order.")
        if payment_intent and not order["stripe_payment_intent"]:
            db.execute("UPDATE flashops.payment_order SET stripe_payment_intent=%s WHERE order_id=%s", (payment_intent, order_id))
        db.execute("UPDATE flashops.payment_order SET stripe_session_id=%s WHERE order_id=%s AND stripe_session_id IS NULL", (session_id, order_id))
    return settle(order_id, identity, receipt, evidence)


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
        require_payment_mode(db, order["method"], creating=False)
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
        if order["method"] == "stripe":
            if not order["stripe_session_id"]:
                abort(409, "Start the card checkout before crediting this order.")
            expected_receipt, expected_evidence = stripepay.receipt_for(order["stripe_session_id"])
            if receipt != expected_receipt or evidence != expected_evidence:
                abort(409, "Card payments are credited from confirmed Stripe checkout evidence.")
        if order["method"] == "momo" and not order["momo_transaction_id"]:
            abort(409, "Start the MTM MoMo prompt before crediting this order.")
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
