#!/usr/bin/env python3
import hashlib
import hmac
import json
import time
import unittest
from unittest.mock import patch

import stripepay


class StripePayments(unittest.TestCase):
    def sign(self, payload, secret, timestamp):
        digest = hmac.new(secret.encode(), str(timestamp).encode() + b"." + payload, hashlib.sha256).hexdigest()
        return f"t={timestamp},v1={digest}"

    def test_webhook_signature_verification(self):
        secret = "whsec_fixturesigningsecret123456"
        payload = json.dumps({"id": "evt_fixture", "type": "checkout.session.completed"}).encode()
        now = 1_800_000_000
        header = self.sign(payload, secret, now)
        self.assertEqual(stripepay.verify_webhook(payload, header, secret, now=now)["id"], "evt_fixture")
        self.assertIsNone(stripepay.verify_webhook(payload + b" ", header, secret, now=now))
        self.assertIsNone(stripepay.verify_webhook(payload, header, secret, now=now + 301))
        self.assertIsNone(stripepay.verify_webhook(payload, "t=1,v1=bad", secret, now=now))
        self.assertIsNone(stripepay.verify_webhook(payload, header, "", now=now))

    def test_receipt_and_public_summary(self):
        receipt, evidence = stripepay.receipt_for("cs_test_" + "a" * 24)
        self.assertRegex(receipt, r"^ST[A-F0-9]{16}$")
        self.assertTrue(evidence.startswith("Stripe Checkout cs_test_"))
        row = {
            "enabled": True,
            "publishable_key": "pk_test_fixture123456",
            "secret_encrypted": b"secret",
            "webhook_secret_encrypted": b"webhook",
            "unit_amount_minor": 100,
        }
        summary = stripepay.public_summary(row, True)
        self.assertTrue(summary["ready"] and summary["has_secret"] and summary["has_webhook"])
        self.assertEqual(summary["publishable_key"], "pk_test_fixture123456")
        self.assertNotIn("secret_key", summary)
        self.assertEqual(summary["webhook_url"], "https://bf16.tech/flashapi/api/stripe/webhook")

    def test_checkout_session_request(self):
        settings = {"secret_key": "sk_test_fixture123456", "unit_amount_minor": 100}
        order = {"order_id": "11111111-2222-4111-8222-333333333333", "user_id": 7, "wallet_units": 5, "kes_minor": 500}
        captured = {}

        def fake_api(_settings, method, path, params=None):
            captured.update(method=method, path=path, params=params)
            return {"id": "cs_test_fixture123456", "url": "https://checkout.stripe.com/c/pay/fixture"}

        with patch("stripepay._api", side_effect=fake_api):
            session = stripepay.create_checkout(settings, order, "customer@example.com", "https://bf16.tech")
        self.assertEqual(session["id"], "cs_test_fixture123456")
        self.assertEqual(captured["method"], "POST")
        self.assertEqual(captured["path"], "/v1/checkout/sessions")
        params = captured["params"]
        self.assertEqual(params["mode"], "payment")
        self.assertEqual(params["customer_email"], "customer@example.com")
        self.assertEqual(params["line_items[0][price_data][currency]"], "usd")
        self.assertEqual(params["line_items[0][price_data][unit_amount]"], "100")
        self.assertEqual(params["line_items[0][quantity]"], "5")
        self.assertEqual(params["metadata[order_id]"], order["order_id"])
        self.assertIn("stripe=success", params["success_url"])

    def test_settings_validation_rejects_bad_keys(self):
        cipher = None
        base = {
            "enabled": False,
            "publishable_key": "pk_test_fixture123456",
            "secret_key": "",
            "webhook_secret": "",
            "unit_amount_minor": 100,
        }
        for patch_data in (
            {"enabled": "yes"},
            {"publishable_key": "invalid"},
            {"secret_key": "bad_key"},
            {"webhook_secret": "bad_secret"},
            {"unit_amount_minor": 1},
        ):
            with self.subTest(patch_data=patch_data):
                with self.assertRaises(ValueError):
                    stripepay.save(1, {**base, **patch_data}, cipher)

    def test_ready_query_shape(self):
        class Result:
            def __init__(self, row):
                self.row = row

            def fetchone(self):
                return self.row

        class Db:
            def __init__(self, row):
                self.row = row
                self.sql = ""

            def execute(self, sql):
                self.sql = sql
                return Result(self.row)

        db = Db({"ready": True, "unit_amount_minor": 150})
        self.assertEqual(stripepay.ready(db), (True, 150))
        self.assertIn("webhook_secret_encrypted IS NOT NULL", db.sql)
        self.assertEqual(stripepay.ready(Db(None)), (False, 100))


if __name__ == "__main__":
    unittest.main()
