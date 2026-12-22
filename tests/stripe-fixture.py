#!/usr/bin/env python3
"""Exercise Stripe checkout, signed webhook settlement and fallback sync with a local double."""
import hashlib
import hmac
import json
import os
import secrets
import time
from unittest.mock import patch
from uuid import uuid4

from app import app
import gateway
import providers
import stripepay
from store import transaction

OPS = "/flashapi/api"
ORIGIN = "http://localhost:8008"


def identity(credentials):
    session = gateway.api("/api/user/login", body=credentials)
    return session["access_token"], session["user"]["id"]


def headers(user=None, origin=True):
    result = {}
    if origin:
        result["Origin"] = ORIGIN
    if user:
        result.update(Authorization="Bearer " + user[0])
        result["New-Api-User"] = str(user[1])
    return result


def settings_row():
    with transaction() as db:
        return db.execute("SELECT * FROM flashops.stripe_settings WHERE singleton").fetchone()


def restore_settings(previous):
    with transaction() as db:
        db.execute(
            """UPDATE flashops.stripe_settings SET enabled=%s,publishable_key=%s,secret_encrypted=%s,
               webhook_secret_encrypted=%s,unit_amount_minor=%s,changed_at=now(),changed_by=%s WHERE singleton""",
            (previous["enabled"], previous["publishable_key"], previous["secret_encrypted"],
             previous["webhook_secret_encrypted"], previous["unit_amount_minor"],
             previous["changed_by"]),
        )


def signed(payload, secret):
    timestamp = int(time.time())
    digest = hmac.new(secret.encode(), str(timestamp).encode() + b"." + payload, hashlib.sha256).hexdigest()
    return f"t={timestamp},v1={digest}"


def main():
    assert providers.MODE == "testing", "This verification is private to testing."
    root_name = os.environ.get("OPS_ADMIN_USERNAME", "")
    root_password = os.environ.get("OPS_ADMIN_PASSWORD", "")
    assert root_name and root_password, "Provision the settlement administrator login first."
    root = identity({"username": root_name, "password": root_password})
    customer = {"username": "stripe" + secrets.token_hex(4), "password": secrets.token_urlsafe(18)}
    options = {item["key"]: item["value"] for item in gateway.api("/api/option/", identity=root)}
    gateway.update_option(root, "RegisterEnabled", "true")
    gateway.update_option(root, "EmailVerificationEnabled", "false")
    try:
        gateway.api("/api/user/register", body=customer)
    finally:
        gateway.update_option(root, "EmailVerificationEnabled", options.get("EmailVerificationEnabled", "false"))
        gateway.update_option(root, "RegisterEnabled", options.get("RegisterEnabled", "false"))
    customer = identity(customer)

    previous = settings_row()
    webhook_secret = "whsec_fixturesigningsecret123456"
    sessions = {}

    def fake_api(_settings, method, path, params=None):
        if method == "GET" and path == "/v1/account":
            return {"id": "acct_fixture"}
        if method == "POST" and path == "/v1/checkout/sessions":
            session_id = "cs_test_" + uuid4().hex[:24]
            session = {
                "id": session_id,
                "url": "https://checkout.stripe.com/c/pay/" + session_id,
                "status": "open",
                "payment_status": "unpaid",
                "payment_intent": "",
            }
            sessions[session_id] = session
            return session
        if method == "GET" and path.startswith("/v1/checkout/sessions/"):
            session_id = path.rsplit("/", 1)[-1]
            if session_id in sessions:
                return sessions[session_id]
        raise AssertionError(f"Unexpected Stripe double request: {method} {path}")

    try:
        with app.test_client() as client, patch("stripepay._api", side_effect=fake_api):
            saved = client.post(OPS + "/stripe", headers=headers(root), json={
                "enabled": True,
                "publishable_key": "pk_test_fixturekey123456",
                "secret_key": "sk_test_fixturekey123456",
                "webhook_secret": webhook_secret,
                "unit_amount_minor": 100,
            })
            assert saved.status_code == 200 and saved.json["ready"], saved.json
            status = client.get(OPS + "/status", headers=headers(customer))
            assert status.status_code == 200 and status.json["stripe"]["enabled"] is True, status.json

            order = client.post(OPS + "/orders", headers=headers(customer), json={"units": 1, "method": "stripe"})
            assert order.status_code == 201, order.json
            order_data = order.json
            assert order_data["amount_minor"] == 100 and order_data["currency"] == "USD"
            checkout = client.post(
                OPS + "/orders/" + order_data["order_id"] + "/checkout", headers=headers(customer), json={}
            )
            assert checkout.status_code == 200, checkout.json
            session_id = checkout.json["session_id"]
            assert session_id in sessions and checkout.json["url"].startswith("https://checkout.stripe.com/")

            event = {
                "id": "evt_fixture_paid",
                "type": "checkout.session.completed",
                "data": {"object": {
                    "id": session_id,
                    "status": "complete",
                    "payment_status": "paid",
                    "payment_intent": "pi_fixture_1",
                    "metadata": {"order_id": order_data["order_id"]},
                }},
            }
            payload = json.dumps(event).encode()
            signature = signed(payload, webhook_secret)
            bad = client.post(OPS + "/stripe/webhook", data=payload,
                              headers={"Stripe-Signature": "t=1,v1=bad", "Content-Type": "application/json"})
            assert bad.status_code == 400, bad.json
            paid = client.post(OPS + "/stripe/webhook", data=payload,
                               headers={"Stripe-Signature": signature, "Content-Type": "application/json"})
            assert paid.status_code == 200 and paid.json["received"] is True, paid.json
            assert gateway.api("/api/user/self", identity=customer)["quota"] == 500000
            replay = client.post(OPS + "/stripe/webhook", data=payload,
                                 headers={"Stripe-Signature": signature, "Content-Type": "application/json"})
            assert replay.status_code == 200
            assert gateway.api("/api/user/self", identity=customer)["quota"] == 500000

            fallback_order = client.post(OPS + "/orders", headers=headers(customer), json={"units": 5, "method": "stripe"})
            assert fallback_order.status_code == 201, fallback_order.json
            fallback_id = fallback_order.json["order_id"]
            fallback_checkout = client.post(
                OPS + "/orders/" + fallback_id + "/checkout", headers=headers(customer), json={}
            )
            assert fallback_checkout.status_code == 200, fallback_checkout.json
            fallback_session = fallback_checkout.json["session_id"]
            sessions[fallback_session].update(status="complete", payment_status="paid", payment_intent="pi_fixture_2")
            refreshed = client.get(OPS + "/status", headers=headers(customer))
            assert refreshed.status_code == 200, refreshed.json
            assert gateway.api("/api/user/self", identity=customer)["quota"] == 3000000
            credited = next(row for row in refreshed.json["orders"] if row["order_id"] == fallback_id)
            assert credited["state"] == "credited"

            expired_order = client.post(OPS + "/orders", headers=headers(customer), json={"units": 1, "method": "stripe"})
            assert expired_order.status_code == 201
            expired_id = expired_order.json["order_id"]
            expired_checkout = client.post(
                OPS + "/orders/" + expired_id + "/checkout", headers=headers(customer), json={}
            )
            expired_session = expired_checkout.json["session_id"]
            expired_event = {
                "id": "evt_fixture_expired",
                "type": "checkout.session.expired",
                "data": {"object": {"id": expired_session, "status": "expired"}},
            }
            expired_payload = json.dumps(expired_event).encode()
            expired = client.post(
                OPS + "/stripe/webhook", data=expired_payload,
                headers={"Stripe-Signature": signed(expired_payload, webhook_secret), "Content-Type": "application/json"},
            )
            assert expired.status_code == 200
            with transaction() as db:
                row = db.execute(
                    "SELECT state,stripe_payment_intent FROM flashops.payment_order WHERE order_id=%s", (expired_id,)
                ).fetchone()
                assert row["state"] == "failed", row
                paid_row = db.execute(
                    "SELECT receipt,stripe_payment_intent FROM flashops.payment_order WHERE order_id=%s",
                    (order_data["order_id"],),
                ).fetchone()
                assert paid_row["receipt"] == stripepay.receipt_for(session_id)[0]
                assert paid_row["stripe_payment_intent"] == "pi_fixture_1"
    finally:
        restore_settings(previous)

    print("Stripe double: saved settings, created USD checkout, rejected a bad signature, credited a signed paid webhook once, confirmed a paid session on status sync, and expired an abandoned checkout.")


if __name__ == "__main__":
    main()
