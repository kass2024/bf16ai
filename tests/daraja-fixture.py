#!/usr/bin/env python3
"""Exercise checkout, callback reconciliation and wallet settlement with a local Daraja double."""
from decimal import Decimal
import json
import os
import secrets
import sys
from unittest.mock import patch
from uuid import uuid4

from app import app
import gateway
import providers
from store import transaction

OPS = "/flashapi/api"
ORIGIN = "http://localhost:8008"


def identity(credentials):
    session = gateway.api("/api/user/login", body=credentials)
    return session["access_token"], session["user"]["id"]


def headers(user=None):
    result = {"Origin": ORIGIN}
    if user:
        result.update(Authorization="Bearer " + user[0])
        result["New-Api-User"] = str(user[1])
    return result


def main():
    assert providers.MODE == "testing", "This verification is private to testing."
    root = identity(json.load(sys.stdin))
    customer = {"username": "stk" + secrets.token_hex(4), "password": secrets.token_urlsafe(18)}
    options = {item["key"]: item["value"] for item in gateway.api("/api/option/", identity=root)}
    gateway.update_option(root, "RegisterEnabled", "true")
    gateway.update_option(root, "EmailVerificationEnabled", "false")
    try:
        gateway.api("/api/user/register", body=customer)
    finally:
        gateway.update_option(root, "EmailVerificationEnabled", options.get("EmailVerificationEnabled", "false"))
        gateway.update_option(root, "RegisterEnabled", options.get("RegisterEnabled", "false"))
    customer = identity(customer)

    issued = {}
    direct_routes = []

    def vendor(action, body):
        direct_routes.append(action)
        if action == "initiate":
            checkout = "ws_CO_fixture_" + uuid4().hex
            callback_path = body["CallBackURL"].removeprefix("https://bf16.tech")
            issued["latest"] = (checkout, callback_path)
            return {"ResponseCode": "0", "CheckoutRequestID": checkout}
        assert action == "query"
        return {"ResultCode": "0", "CheckoutRequestID": body["CheckoutRequestID"]}

    def send_callback(client, path, checkout, receipt, minor):
        body = {"Body": {"stkCallback": {
            "CheckoutRequestID": checkout, "ResultCode": 0,
            "CallbackMetadata": {"Item": [
                {"Name": "MpesaReceiptNumber", "Value": receipt},
                {"Name": "Amount", "Value": minor / 100},
            ]},
        }}}
        assert client.post(path, json=body).status_code == 200

    receipt = "TEST" + uuid4().hex[:12].upper()
    with app.test_client() as client, patch("payments.daraja", side_effect=vendor):
        with patch.dict(os.environ, {"DARAJA_SANDBOX_ENABLED": "true", "OPS_CALLBACK_ORIGIN": "https://bf16.tech"}):
            for attempt in range(2):
                order = client.post(OPS + "/orders", json={"units": 1, "method": "daraja"}, headers=headers(customer))
                assert order.status_code == 201, order.json
                data = order.json
                base = f"{OPS}/orders/{data['order_id']}"
                accepted = client.post(base + "/initiate", headers=headers(customer), json={"mobile": "254700000000"})
                assert accepted.status_code == 200, accepted.json
                checkout, callback = issued["latest"]
                evidence = {"receipt": receipt, "evidence": "local Daraja double statement"}
                send_callback(client, callback, checkout, receipt, data["kes_minor"] + 100)
                assert client.post(base + "/settle", headers=headers(root), json=evidence).status_code == 409
                send_callback(client, callback, checkout, receipt, data["kes_minor"])
                result = client.post(base + "/settle", headers=headers(root), json=evidence)
                if attempt == 0:
                    assert result.status_code == 200 and result.json["state"] == "credited", result.json
                    assert client.post(base + "/settle", headers=headers(root), json=evidence).status_code == 200
                else:
                    assert result.status_code == 409, result.json
    assert direct_routes.count("initiate") == 2
    assert gateway.api("/api/user/self", identity=customer)["quota"] == 500000
    with transaction() as db:
        row = db.execute(
            "SELECT count(*) AS total, coalesce(sum(kes_minor),0) AS total_kes FROM flashops.payment_order WHERE receipt=%s",
            (receipt,),
        ).fetchone()
        assert row["total"] == 1 and row["total_kes"] > Decimal(0)
    print("Daraja double: initiated, rejected a mismatched callback, verified matching settlement, replayed once, and rejected a duplicate receipt across orders.")


if __name__ == "__main__":
    main()
