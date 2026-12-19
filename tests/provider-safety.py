#!/usr/bin/env python3
"""Verify upstream spend policy without opening external sockets."""
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

from app import app, CIPHER, RELAY
from providers import origin, wallet_cost
from store import transaction

MODEL = "ops-safety-verify"
HEADERS = {"Authorization": "Bearer " + RELAY}
CHAT = {"model": MODEL, "messages": [{"role":"user","content":"Private fixture"}], "max_tokens": 16}


def relay():
    with app.test_client() as client:
        return client.post(f"/providers/{MODEL}/v1/chat/completions", headers=HEADERS, json=CHAT).status_code


def main():
    for forbidden in ("http://example.com/v1", "https://169.254.169.254/v1", "https://example.com:8443/v1", "https://example.com/v1?token=x"):
        try:
            origin(forbidden)
        except ValueError:
            continue
        raise AssertionError(f"Invalid upstream accepted: {forbidden}")
    assert origin("https://api.deepseek.com").hostname == "api.deepseek.com"

    with transaction() as db:
        assert db.execute("SELECT install_mode FROM flashops.launch_gate").fetchone()["install_mode"] == "testing"
        db.execute(
            """INSERT INTO flashops.provider
               (slug,kind,display_name,base_url,secret,model,upstream_model,wholesale_input,wholesale_cached,
                wholesale_output,retail_input,retail_cached,retail_output,pricing_applied)
               VALUES (%s,'openai','Safety test','https://example.com/v1',%s,%s,%s,1,0.25,2,3,1,4,true)
               ON CONFLICT (slug) DO UPDATE SET requests_remaining=0,approval_reference=NULL,allow_until=NULL""",
            (MODEL, CIPHER.encrypt(uuid4().hex.encode()), MODEL, MODEL),
        )
        rate = db.execute("SELECT * FROM flashops.provider WHERE slug=%s", (MODEL,)).fetchone()
        assert wallet_cost(rate, 10, 2, 4, "wholesale") == Decimal("0.0000165")
    with patch("providers.PublicHTTPSConnection") as connection:
        connection.return_value.request.side_effect = OSError("offline test double")
        assert relay() == 403
        connection.assert_not_called()
        with transaction() as db:
            db.execute(
                "UPDATE flashops.provider SET approval_reference='offline test double',requests_remaining=1,allow_until=now()+interval '1 minute' WHERE slug=%s",
                (MODEL,),
            )
        with ThreadPoolExecutor(max_workers=4) as pool:
            result = list(pool.map(lambda _: relay(), range(4)))
        assert sorted(result) == [403, 403, 403, 502], result
        assert connection.call_count == 1
        with transaction() as db:
            db.execute(
                "UPDATE flashops.provider SET approval_reference=NULL,requests_remaining=0,allow_until=NULL,secret=NULL,pricing_applied=false WHERE slug=%s",
                (MODEL,),
            )
    print("Upstream double: rejected invalid endpoints, forbade unapproved calls, and consumed one allowance across four concurrent requests.")


if __name__ == "__main__":
    main()
