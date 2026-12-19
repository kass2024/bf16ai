#!/usr/bin/env python3
from datetime import datetime, timezone
from decimal import Decimal
import unittest

from finance import read_statements
from finance_math import bounds, build_retail, rate_window, rates, token_cost, unit_margin, usage_tokens
from finance_reports import summarize_costs
from providers import public_completion


class FinanceMath(unittest.TestCase):
    def setUp(self):
        self.peak = rates({"cached": "0.006", "input": "0.30", "output": "1.20"})
        self.offpeak = rates({"cached": "0.003", "input": "0.15", "output": "0.60"})
        self.retail = rates({"cached": "0.012", "input": "0.60", "output": "2.40"})

    def test_exact_cost_and_margin(self):
        counts = (10000, 2000, 1000)
        self.assertEqual(token_cost(self.peak, counts), Decimal("0.003612"))
        self.assertEqual(token_cost(self.offpeak, counts), Decimal("0.001806"))
        self.assertEqual(token_cost(self.retail, counts), Decimal("0.007224"))
        self.assertEqual(unit_margin(token_cost(self.retail, counts), token_cost(self.peak, counts)), Decimal("50"))
        self.assertEqual(unit_margin(token_cost(self.retail, counts), token_cost(self.offpeak, counts)), Decimal("75"))

    def test_markup_and_cost_floor(self):
        mark = build_retail(self.peak, self.offpeak, "markup", markup="25")
        self.assertEqual(mark, {"cached":Decimal("0.0075"),"input":Decimal("0.375"),"output":Decimal("1.5")})
        with self.assertRaises(ValueError):
            build_retail(self.peak, self.offpeak, "fixed", {**self.retail, "cached":"0.00599999"})
        with self.assertRaises(ValueError):
            rates({**self.retail, "input":0.03})
        self.assertEqual(build_retail(self.offpeak, self.peak, "markup", markup="100"), self.retail)

    def test_native_boundaries_and_holiday(self):
        checks = [(0,59,"offpeak"),(1,0,"peak"),(3,59,"peak"),(4,0,"offpeak"),
                  (5,59,"offpeak"),(6,0,"peak"),(9,59,"peak"),(10,0,"offpeak")]
        for hour,minute,expected in checks:
            with self.subTest(hour=hour, minute=minute):
                self.assertEqual(rate_window(datetime(2026,12,21,hour,minute,tzinfo=timezone.utc),False,True),expected)
        self.assertEqual(rate_window(datetime(2026,12,19,1,tzinfo=timezone.utc),False,True),"offpeak")
        self.assertEqual(rate_window(datetime(2026,10,1,1,tzinfo=timezone.utc),True,True),"offpeak")
        self.assertEqual(rate_window(datetime(2028,1,3,1,tzinfo=timezone.utc),False,False),"peak-calendar-pending")

    def test_missing_and_inconsistent_provider_usage(self):
        data = {"prompt_tokens":1000,"prompt_cache_hit_tokens":250,"prompt_cache_miss_tokens":750,"completion_tokens":85}
        self.assertEqual(usage_tokens(data,True),(1000,250,85))
        self.assertIsNone(usage_tokens({**data,"prompt_cache_miss_tokens":748},True))
        self.assertIsNone(usage_tokens({"prompt_tokens":1,"completion_tokens":2},True))
        self.assertEqual(usage_tokens({"prompt_tokens":1,"completion_tokens":2},False),(1,0,2))

    def test_reporting_intervals(self):
        start,end = bounds("weekly","2026-12-19")
        self.assertEqual((start.date().isoformat(),end.date().isoformat()),("2026-12-14","2026-12-21"))
        start,end = bounds("monthly","2026-12-19")
        self.assertEqual((start.date().isoformat(),end.date().isoformat()),("2026-12-01","2027-01-01"))
        self.assertEqual(bounds("daily","2026-12-19")[0].utcoffset().total_seconds(),10800)

    def test_statement_import_requires_explicit_labels_and_complete_rows(self):
        result = list(read_statements(
            "date,provider_slug,amount,currency,reference\n2026-12-19,deepseek-flash,1.000034,USD,invoice-001"
        ))
        self.assertEqual(result[0]["kind"],"statement")
        self.assertEqual(result[0]["amount"],"1.000034")
        with self.assertRaises(ValueError):
            list(read_statements("date,amount\n2026-12-19,1.00"))
        with self.assertRaises(ValueError):
            list(read_statements("date,provider_slug,amount,currency,reference\n2026-12-19,deepseek-flash,1,USD"))

    def test_customer_response_keeps_usage_without_provider_financial_fields(self):
        upstream = {
            "id": "example", "object": "chat.completion.chunk", "provider_key": "private",
            "choices": [{"index": 0, "delta": {"content": "sample", "reasoning_content": "reason", "cost": 3}}],
            "usage": {"prompt_tokens": 6, "completion_tokens": 3, "wholesale_cost_usd": "0.03",
                      "prompt_tokens_details": {"cached_tokens": 2, "cache_cost": 5}},
        }
        result = public_completion(upstream, "retail-model")
        self.assertEqual(result["model"], "retail-model")
        self.assertNotIn("provider_key", result)
        self.assertEqual(result["usage"], {"prompt_tokens": 6, "completion_tokens": 3,
                                          "prompt_tokens_details": {"cached_tokens": 2}})
        self.assertEqual(result["choices"], [{"index": 0, "delta": {"content": "sample", "reasoning_content": "reason"}}])

    def test_statement_overrides_rated_without_double_count(self):
        rows = [
            dict(provider_slug="a",service_day="day1",rated=Decimal("3"),confirmed=Decimal("2"),
                 resolved=Decimal("4"),unknown=2),
            dict(provider_slug="a",service_day="day2",rated=Decimal("7"),confirmed=Decimal(0),
                 resolved=Decimal("7"),unknown=1),
        ]
        money = summarize_costs(rows,{("a","day1"):Decimal("4.25"),("b","day2"):Decimal("1")})
        self.assertEqual(money["applied_cost"],Decimal("12.25"))
        self.assertEqual(money["statement_variance"],Decimal("1.25"))
        self.assertEqual(money["unknown_requests"],1)
        self.assertEqual(money["uncovered_provider_days"],1)
        self.assertFalse(money["final"])


if __name__ == "__main__":
    unittest.main()
