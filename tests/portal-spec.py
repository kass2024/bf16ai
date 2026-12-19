#!/usr/bin/env python3
import unittest
from decimal import Decimal

from portal import key_request, money_text, price_text, token_view


class PortalSpec(unittest.TestCase):
    def setUp(self):
        self.published = [
            {"model": "deepseek-flash", "display_name": "DeepSeek", "simulated": False,
             "input": "0.6", "cached": "0.012", "output": "2.4"},
            {"model": "flashapi-fixture", "display_name": "Fixture", "simulated": True,
             "input": "2", "cached": "1", "output": "4"},
        ]

    def test_limited_key_is_converted_to_quota_and_expiry(self):
        body = key_request({
            "name": "  Production backend  ", "unlimited_quota": False, "limit_usd": "1.50",
            "expires_in_days": 7, "models": ["deepseek-flash", "deepseek-flash"],
        }, self.published, now=1_700_000_000)
        self.assertEqual(body, {
            "name": "Production backend", "remain_quota": 750000, "unlimited_quota": False,
            "expired_time": 1_700_000_000 + 7 * 86400, "model_limits_enabled": True,
            "model_limits": "deepseek-flash",
        })

    def test_unlimited_key_without_expiry_or_model_limits(self):
        body = key_request({"name": "All models", "unlimited_quota": True, "limit_usd": "5", "models": []},
                           self.published, now=1_700_000_000)
        self.assertEqual(body["remain_quota"], 0)
        self.assertEqual(body["expired_time"], -1)
        self.assertFalse(body["model_limits_enabled"])
        self.assertEqual(body["model_limits"], "")

    def test_invalid_key_requests_are_rejected(self):
        cases = [
            {"name": "", "unlimited_quota": True},
            {"name": "x" * 41, "unlimited_quota": True},
            {"name": "ok", "unlimited_quota": True, "expires_in_days": -1},
            {"name": "ok", "unlimited_quota": True, "expires_in_days": "7"},
            {"name": "ok", "unlimited_quota": False, "limit_usd": "0"},
            {"name": "ok", "unlimited_quota": False, "limit_usd": "10000.01"},
            {"name": "ok", "unlimited_quota": False, "limit_usd": 5.0},
            {"name": "ok", "unlimited_quota": "yes"},
            {"name": "ok", "unlimited_quota": True, "models": ["not-published"]},
            {"name": "ok", "unlimited_quota": True, "models": "deepseek-flash"},
        ]
        for payload in cases:
            with self.subTest(payload=payload):
                with self.assertRaises(ValueError):
                    key_request(payload, self.published, now=1_700_000_000)

    def test_token_view_drops_secrets_and_defaults_missing_fields(self):
        view = token_view({
            "id": 9, "name": "backend", "key": "secret-value", "status": 1, "remain_quota": 750000,
            "used_quota": 250000, "unlimited_quota": False, "expired_time": -1,
            "model_limits_enabled": True, "model_limits": "deepseek-flash", "allow_ips": "127.0.0.1",
        })
        self.assertEqual(view["id"], 9)
        self.assertEqual(view["remain_quota"], 750000)
        self.assertTrue(view["model_limits_enabled"])
        self.assertNotIn("key", view)
        self.assertNotIn("allow_ips", view)
        self.assertEqual(token_view({})["name"], "")
        self.assertIsNone(token_view(None))

    def test_price_and_money_formatting(self):
        self.assertEqual(price_text(Decimal("0.60000000")), "0.6")
        self.assertEqual(price_text(Decimal("0.00000001")), "0.00000001")
        self.assertEqual(price_text(Decimal("0")), "0")
        self.assertEqual(money_text(Decimal("1.23456789"), Decimal("0.000001")), "1.234568")
        self.assertEqual(money_text(Decimal("150"), Decimal("0.0001")), "150.0000")


if __name__ == "__main__":
    unittest.main()
