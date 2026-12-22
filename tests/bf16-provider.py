#!/usr/bin/env python3
import unittest
from decimal import Decimal

import bf16ai


class Bf16Provider(unittest.TestCase):
    def sample_catalog(self):
        return [
            {
                "id": "deepseek/deepseek-v4.1-flash-uncensored",
                "bf16": {
                    "slug": "deepseek-v4-1-flash-uncensored",
                    "display_name": "DeepSeek V4.1 Flash 1214 (Uncensored)",
                    "status": "active",
                    "commercial_resale_permitted": True,
                    "pricing_usd_per_1m": {"input": "0.24", "cached_input": "0.045", "output": "0.90"},
                },
            },
            {
                "id": "bf16/auto",
                "bf16": {"display_name": "Smart router", "status": "active", "commercial_resale_permitted": True},
            },
            {
                "id": "blocked/model",
                "bf16": {
                    "display_name": "No resale",
                    "status": "active",
                    "commercial_resale_permitted": False,
                    "pricing_usd_per_1m": {"input": "1", "cached_input": "0.1", "output": "2"},
                },
            },
            {
                "id": "org/per-token-priced",
                "bf16": {"display_name": "Per token", "status": "active", "commercial_resale_permitted": True},
                "pricing": {"prompt": "0.0000005", "input_cache_read": "0.0000001", "completion": "0.0000015"},
            },
        ]

    def test_catalog_filters_resale_and_router_models(self):
        entries, skipped = bf16ai.normalize_catalog(self.sample_catalog(), require_resale=True)
        self.assertEqual([entry["model"] for entry in entries],
                         ["deepseek/deepseek-v4.1-flash-uncensored", "org/per-token-priced"])
        self.assertEqual(entries[0]["slug"], "bf16-deepseek-v4-1-flash-uncensored")
        self.assertEqual(entries[0]["display_name"], "bf16.ai DeepSeek V4.1 Flash 1214 (Uncensored)")
        self.assertEqual(entries[0]["peak"], {"input": "0.24000000", "cached": "0.04500000", "output": "0.90000000"})
        self.assertEqual(entries[1]["peak"], {"input": "0.50000000", "cached": "0.10000000", "output": "1.50000000"})
        reasons = {row["model"]: row["reason"] for row in skipped}
        self.assertEqual(reasons["bf16/auto"], "no fixed per-token pricing")
        self.assertEqual(reasons["blocked/model"], "commercial resale is not permitted")

    def test_resale_filter_can_be_disabled_for_review(self):
        entries, skipped = bf16ai.normalize_catalog(self.sample_catalog(), require_resale=False)
        self.assertIn("blocked/model", [entry["model"] for entry in entries])
        self.assertNotIn("blocked/model", [row["model"] for row in skipped])

    def test_validation_helpers(self):
        self.assertEqual(bf16ai._base_url("https://api.bf16.ai/v1"), "https://api.bf16.ai/v1")
        with self.assertRaises(ValueError):
            bf16ai._base_url("https://api.deepseek.com")
        with self.assertRaises(ValueError):
            bf16ai._base_url("https://api.bf16.ai")
        self.assertEqual(bf16ai._percent("100"), Decimal("100.000000"))
        with self.assertRaises(ValueError):
            bf16ai._percent("-1")
        self.assertEqual(bf16ai._slug("deepseek/deepseek-v4.1-flash-uncensored-fast",
                                      "deepseek-v4-1-flash-uncensored-fast"), "bf16-deepseek-v4-1-flash-uncensored-fast")
        self.assertLessEqual(len(bf16ai._slug("deepseek/deepseek-v4.1-flash-uncensored-fast")), 40)

    def test_me_response_parsing(self):
        body = {
            "balance": {"available_usd": "19.95", "reserved_usd": "0.05"},
            "tier": {"id": "l1", "name": "Tier 1", "max_concurrent_requests": 10},
            "concurrency": {"limit": 10, "in_use": 2},
        }
        available, reserved, tier, limit, in_use = bf16ai._me_numbers(body)
        self.assertEqual((available, reserved), (Decimal("19.95000000"), Decimal("0.05000000")))
        self.assertEqual((tier, limit, in_use), ("Tier 1", 10, 2))
        with self.assertRaises(ValueError):
            bf16ai._me_numbers({"balance": {"available_usd": "-5"}})


if __name__ == "__main__":
    unittest.main()
