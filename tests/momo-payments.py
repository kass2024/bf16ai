#!/usr/bin/env python3
import unittest

import momo


class MomoPayments(unittest.TestCase):
    def test_phone_normalization(self):
        self.assertEqual(momo.normalize_phone("250788520750"), "250788520750")
        self.assertEqual(momo.normalize_phone("0788520750"), "250788520750")
        self.assertEqual(momo.normalize_phone("788520750"), "250788520750")
        self.assertEqual(momo.normalize_phone("+250 788 520 750"), "250788520750")
        for bad in ("", "12345", "254788520750", "2501", None):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    momo.normalize_phone(bad)

    def test_status_classification(self):
        self.assertEqual(momo.classify({"statusDesc": "PENDING", "status": 200}), "pending")
        self.assertEqual(momo.classify({"statusDesc": "SUCCESS", "status": 200}), "success")
        self.assertEqual(momo.classify({"statusDesc": "SUCCESSFUL"}), "success")
        self.assertEqual(momo.classify({"statusDesc": "FAILED"}), "failed")
        self.assertEqual(momo.classify({"statusDesc": "TARGET_AUTHORIZATION"}), "failed")
        self.assertEqual(momo.classify({"resultCode": "0"}), "success")
        self.assertEqual(momo.classify({"data": {"status": "PROCESSING"}}), "pending")

    def test_receipt_and_validation(self):
        self.assertEqual(momo.receipt_for("FLASHAPI_ABC_123", "27133178179"), "27133178179")
        self.assertRegex(momo.receipt_for("FLASHAPI_ABC_123"), r"^MO[A-F0-9]{16}$")
        self.assertEqual(momo._base_url("http://41.186.14.66:443/"), "http://41.186.14.66:443")
        with self.assertRaises(ValueError):
            momo._base_url("ftp://example.com")
        with self.assertRaises(ValueError):
            momo._rate("0")
        self.assertEqual(str(momo._rate("1482.3799")), "1482.3799")


if __name__ == "__main__":
    unittest.main()
