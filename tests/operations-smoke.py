#!/usr/bin/env python3
"""Run the no-charge customer journey on the private testing deployment."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import secrets
import time
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:8008"
OPS = "/flashapi/api"
MODEL = "flashapi-fixture"


def request(path, body=None, identity=None, bearer=None, method=None, expected=(200,), raw=False):
    headers = {"Accept": "application/json", "Origin": BASE}
    if body is not None:
        headers["Content-Type"] = "application/json"
    if identity:
        headers["Authorization"] = "Bearer " + identity[0]
        headers["New-Api-User"] = str(identity[1])
    if bearer:
        headers["Authorization"] = "Bearer " + bearer
    req = urllib.request.Request(
        BASE + path, data=json.dumps(body).encode() if body is not None else None, headers=headers, method=method,
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as response:
            code, data = response.status, response.read()
    except urllib.error.HTTPError as response:
        code, data = response.status, response.read()
    if code not in expected:
        try:
            outcome = json.loads(data)
            detail = outcome.get("error", {}).get("message") or outcome.get("message")
        except (ValueError, AttributeError):
            detail = None
        raise AssertionError(f"{method or ('POST' if body is not None else 'GET')} {path} returned {code}: {detail}")
    return data if raw else json.loads(data)


def okay(path, body=None, identity=None, method=None):
    response = request(path, body, identity, method=method)
    assert response.get("success"), (path, response.get("message"))
    return response.get("data")


def login(credentials):
    result = okay("/api/user/login", credentials)
    return result["access_token"], result["user"]["id"]


def set_option(root, key, value):
    okay("/api/option/", {"key": key, "value": value}, root, "PUT")


def option_value(root, key):
    options = okay("/api/option/", identity=root)
    return next((item["value"] for item in options if item["key"] == key), "false")


def current_quota(user):
    return okay("/api/user/self", identity=user)["quota"]


def main():
    assert request("/flashapi/api/status", expected=(401,))["error"]
    login_page = request("/flashapi/login", raw=True)
    assert b"Create account" in login_page and b"/flashapi/assets/login.js" in login_page
    wallet_page = request("/flashapi/wallet", raw=True)
    assert b"Developer Console" in wallet_page and b'data-view="keys"' in wallet_page
    admin_page = request("/flashapi/admin", raw=True)
    assert b"data-view=\"finance\"" in admin_page and b"Financial management" in admin_page
    credentials = json.loads(Path("/root/.flashapi-admin.json").read_text())
    root = login(credentials)
    assert request(OPS + "/status", identity=root)["mode"] == "testing"
    request(OPS + "/portal", identity=root, expected=(403,))
    request(OPS + "/finance?scope=production", identity=root, expected=(400,))
    request(OPS + "/finance/rates", {
        "slug": "deepseek-flash", "source": "below-wholesale test", "schedule": "deepseek", "policy": "fixed",
        "peak": {"cached": "0.006", "input": "0.30", "output": "1.20"},
        "offpeak": {"cached": "0.003", "input": "0.15", "output": "0.60"},
        "retail": {"cached": "0.005", "input": "0.60", "output": "2.40"},
    }, root, expected=(400,))
    request(OPS + "/commercial", {"action": "enable", "confirm_commercial": True,
            "reference": "synthetic test must fail"}, root, expected=(403,))

    existing = request(OPS + "/status", identity=root)["providers"]
    fixture = next((record for record in existing if record["slug"] == MODEL), None)
    if fixture:
        assert fixture["kind"] == "fixture" and fixture["model"] == MODEL
    else:
        request(OPS + "/providers", {
            "slug": MODEL, "kind": "fixture", "display_name": "FlashAPI simulated provider",
            "model": MODEL, "upstream_model": MODEL,
            "retail_input": 2, "retail_cached": 1, "retail_output": 4,
            "wholesale_input": 0, "wholesale_cached": 0, "wholesale_output": 0,
        }, root)
    request(OPS + "/providers/" + MODEL + "/publish", {}, root)
    catalog = request(OPS + "/catalog")
    listed = next((row for row in catalog["models"] if row["model"] == MODEL), None)
    assert listed and listed["input"] == "2" and listed["cached"] == "1" and listed["output"] == "4"
    assert set(listed) == {"display_name", "model", "category", "simulated", "input", "cached", "output"}
    assert listed["category"] == "simulated"
    assert "wholesale_input" not in listed and "secret" not in listed
    time.sleep(4)  # New API refreshes its routing cache asynchronously.

    candidate = {"username": "pilot" + secrets.token_hex(3), "password": secrets.token_urlsafe(20)}
    registration = option_value(root, "RegisterEnabled")
    verification = option_value(root, "EmailVerificationEnabled")
    set_option(root, "RegisterEnabled", "true")
    set_option(root, "EmailVerificationEnabled", "false")
    try:
        okay("/api/user/register", candidate)
    finally:
        set_option(root, "EmailVerificationEnabled", verification)
        set_option(root, "RegisterEnabled", registration)
    user = login(candidate)
    assert current_quota(user) == 0
    request(OPS + "/providers", {}, user, expected=(403,))
    request(OPS + "/finance", identity=user, expected=(403,))
    portal = request(OPS + "/portal", identity=user)
    assert portal["username"] == candidate["username"] and portal["balance"]["quota"] == 0
    assert set(portal["balance"]) == {"quota", "usd"}
    assert any(row["model"] == MODEL for row in portal["catalog"])
    assert portal["usage"]["windows"]["30d"]["requests"] == 0
    assert request(OPS + "/keys", identity=user)["items"] == []
    created = request(OPS + "/keys", {
        "name": "portal-smoke", "unlimited_quota": False, "limit_usd": "1.25",
        "expires_in_days": 7, "models": [MODEL],
    }, user, expected=(201,))
    assert created["name"] == "portal-smoke" and created["remain_quota"] == 625000
    assert created["model_limits_enabled"] and created["model_limits"] == MODEL and "key" not in created
    assert any(item["id"] == created["id"] and item["name"] == "portal-smoke"
               for item in request(OPS + "/keys", identity=user)["items"])
    revealed = request(OPS + "/keys/" + str(created["id"]) + "/reveal", {}, user)
    assert revealed["key"].startswith("sk-")
    request(OPS + "/keys", {"name": "bad limit", "unlimited_quota": False, "limit_usd": "0"},
            user, expected=(400,))
    revoked = request(OPS + "/keys/" + str(created["id"]), identity=user, method="DELETE")
    assert revoked["revoked"] is True
    assert not any(item["id"] == created["id"] for item in request(OPS + "/keys", identity=user)["items"])
    okay("/api/token/", {
        "name": "operations-smoke", "remain_quota": 10000, "unlimited_quota": False,
        "expired_time": -1, "model_limits_enabled": True, "model_limits": MODEL,
    }, user)
    items = okay("/api/token/", identity=user)["items"]
    token_id = next(item["id"] for item in items if item["name"] == "operations-smoke")
    chat = {"model": MODEL, "messages": [{"role": "user", "content": "A no-charge staging smoke test."}], "max_tokens": 32}
    try:
        token = okay(f"/api/token/{token_id}/key", {}, user)["key"]
        if not token.startswith("sk-"):
            token = "sk-" + token
        failure = request("/v1/chat/completions", chat, bearer=token, expected=(402, 403))
        assert failure.get("error")
        assert current_quota(user) == 0

        order = request(OPS + "/orders", {"units": 1, "method": "simulated"}, user, expected=(201,))
        assert order["amount_minor"] == 100 and order["currency"] == "USD" and order["state"] == "pending"
        path = OPS + "/orders/" + order["order_id"] + "/settle"
        request(path, {}, user, expected=(403,))
        with ThreadPoolExecutor(max_workers=4) as pool:
            receipts = list(pool.map(lambda _: request(path, {}, root)["receipt"], range(4)))
        assert len(set(receipts)) == 1 and receipts[0].startswith("SIM")
        request(path, {}, root)
        assert current_quota(user) == 500000, "Duplicate or missing simulated customer credit"

        result = request("/v1/chat/completions", chat, bearer=token)
        assert "fixture response" in result["choices"][0]["message"]["content"]
        assert result["usage"]["total_tokens"] == 40
        streamed = request("/v1/chat/completions", dict(chat, stream=True, stream_options={"include_usage": True}), bearer=token, raw=True)
        assert b"fixture response" in streamed and b"data: [DONE]" in streamed
        for _ in range(10):
            quota = current_quota(user)
            if quota == 499904:
                break
            time.sleep(0.5)
        assert quota == 499904, f"Unexpected balance change after two 48-quota calls: {quota}"
        status = request(OPS + "/status", identity=root)
        assert any(row["provider_slug"] == MODEL and row["requests"] >= 2 for row in status["analytics"])
        portal = request(OPS + "/portal", identity=user)
        assert portal["balance"]["quota"] == 499904
        usage = portal["usage"]
        assert usage["windows"]["30d"]["requests"] == 2
        assert usage["windows"]["30d"]["input_tokens"] == 64 and usage["windows"]["30d"]["output_tokens"] == 16
        assert usage["windows"]["30d"]["measured_requests"] == 2
        assert any(row["model"] == MODEL and row["requests"] == 2 for row in usage["models"])
        assert len(usage["recent"]) == 2 and all(row["input_tokens"] == 32 and row["quota"] == 48 for row in usage["recent"])
        for grain in ("weekly", "monthly"):
            period = request(OPS + f"/finance?period={grain}", identity=root)
            assert period["mode"] == "testing" and period["start"] < period["end_exclusive"]
            assert isinstance(period["reconciliation"], list)
        commercial = request(OPS + "/finance?scope=commercial", identity=root)
        assert commercial["mode"] == "commercial"
        assert not any(row["user_id"] == user[1] for row in commercial["requests"])
        report = request(OPS + "/finance?period=daily", identity=root)
        assert report["mode"] == "testing" and float(report["earned_usd"]) == 0
        charged = [item for item in report["requests"] if item["user_id"] == user[1]]
        assert len(charged) == 2, charged
        assert all(item["correlation"] and item["input_tokens"] == 32 and item["quota"] == 48 for item in charged), charged
        assert all(item["cost_basis"] == "usage-rated" and float(item["rated_cost_usd"]) == 0 for item in charged)

    finally:
        okay(f"/api/token/{token_id}", identity=user, method="DELETE")
    request("/v1/chat/completions", chat, bearer=token, expected=(401, 403))
    print("Testing-only activation, role isolation, zero-balance denial, concurrent wallet settlement, exact token deductions, streaming, usage metrics, period and mode isolation, below-cost rejection and revoked key denial passed.")


if __name__ == "__main__":
    main()
