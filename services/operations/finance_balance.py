"""Scheduled read-only DeepSeek balance checks."""
import base64
import json
import os
import ssl

from cryptography.fernet import Fernet

import bf16ai
from finance_math import decimal_value
from providers import PublicHTTPSConnection
from store import transaction


def refresh():
    cipher = Fernet(base64.urlsafe_b64encode(bytes.fromhex(os.environ["OPS_ENCRYPTION_KEY"])))
    with transaction() as db:
        rows = db.execute(
            """SELECT p.slug,p.secret FROM flashops.provider p
               LEFT JOIN flashops.upstream_balance b ON b.provider_slug=p.slug
               WHERE p.kind='openai' AND p.base_url IN ('https://api.deepseek.com','https://api.deepseek.com/')
               AND p.secret IS NOT NULL AND (b.checked_at IS NULL OR b.checked_at<now()-interval '10 minutes')
               ORDER BY p.slug LIMIT 10"""
        ).fetchall()
    for provider in rows:
        slug = provider["slug"]
        conn = PublicHTTPSConnection("api.deepseek.com", timeout=10, context=ssl.create_default_context())
        try:
            conn.request("GET", "/user/balance", headers={
                "Authorization": "Bearer " + cipher.decrypt(bytes(provider["secret"])).decode(),
                "Accept": "application/json",
            })
            response = conn.getresponse()
            if response.status != 200:
                raise ValueError("Provider balance endpoint rejected the request.")
            body = json.loads(response.read(65536))
            balances = body["balance_infos"]
            selected = next((item for item in balances if item["currency"] == "USD"), balances[0])
            currency = selected["currency"]
            if currency not in {"USD","CNY"} or type(body["is_available"]) is not bool:
                raise ValueError("Upstream balance fields are invalid.")
            total = decimal_value(selected["total_balance"])
            topped_up = decimal_value(selected["topped_up_balance"])
            with transaction() as db:
                db.execute(
                    """INSERT INTO flashops.upstream_balance (provider_slug,currency,total_balance,topped_up_balance,available,check_result)
                       VALUES (%s,%s,%s,%s,%s,'ok') ON CONFLICT (provider_slug) DO UPDATE SET checked_at=now(),
                       currency=EXCLUDED.currency,total_balance=EXCLUDED.total_balance,
                       topped_up_balance=EXCLUDED.topped_up_balance,available=EXCLUDED.available,check_result='ok'""",
                    (slug,currency,total,topped_up,body["is_available"]),
                )
                threshold = db.execute("SELECT low_balance_usd FROM flashops.finance_settings").fetchone()["low_balance_usd"]
            if not body["is_available"] or (currency == "USD" and threshold is not None and total <= threshold):
                print(f"Upstream balance alert for {slug}.")
        except (OSError, ValueError, KeyError, IndexError, TypeError):
            with transaction() as db:
                db.execute(
                    """INSERT INTO flashops.upstream_balance (provider_slug,check_result) VALUES (%s,'unavailable')
                       ON CONFLICT (provider_slug) DO UPDATE SET checked_at=now(),check_result='unavailable'""", (slug,),
                )
            print(f"Upstream balance lookup unavailable for {slug}.")
        finally:
            conn.close()
    bf16ai.refresh_balance(cipher)


if __name__ == "__main__":
    refresh()
