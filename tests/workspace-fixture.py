#!/usr/bin/env python3
"""Exercise customer workspace backend: profile, referrals, grants, GPU, limits, security and chat."""
import json
import os
import secrets

from app import app
import gateway
import providers

OPS = "/flashapi/api"
ORIGIN = "http://localhost:8008"


def headers(user=None):
    result = {"Origin": ORIGIN}
    if user:
        result.update(Authorization="Bearer " + user[0])
        result["New-Api-User"] = str(user[1])
    return result


def register(candidate):
    gateway.api("/api/user/register", body=candidate)
    session = gateway.api("/api/user/login", body=candidate)
    return session["access_token"], session["user"]["id"]


def main():
    assert providers.MODE == "testing", "This verification is private to testing."
    root_session = gateway.api("/api/user/login", body={
        "username": os.environ["OPS_ADMIN_USERNAME"], "password": os.environ["OPS_ADMIN_PASSWORD"],
    })
    root = (root_session["access_token"], root_session["user"]["id"])
    options = {item["key"]: item["value"] for item in gateway.api("/api/option/", identity=root)}
    gateway.update_option(root, "RegisterEnabled", "true")
    gateway.update_option(root, "EmailVerificationEnabled", "false")
    try:
        first = register({"username": "wsA" + secrets.token_hex(4), "password": secrets.token_urlsafe(18)})
        second = register({"username": "wsB" + secrets.token_hex(4), "password": secrets.token_urlsafe(18)})
    finally:
        gateway.update_option(root, "EmailVerificationEnabled", options.get("EmailVerificationEnabled", "false"))
        gateway.update_option(root, "RegisterEnabled", options.get("RegisterEnabled", "false"))

    with app.test_client() as client:
        profile = client.get(OPS + "/profile", headers=headers(first))
        assert profile.status_code == 200 and profile.json["user_id"] == first[1], profile.json
        assert profile.json["username"] and profile.json["display_name"] == ""
        saved = client.post(OPS + "/profile", headers=headers(first), json={
            "display_name": "Workspace Tester", "company": "Example Labs", "country": "Global",
            "billing_email": "billing@example.com",
        })
        assert saved.status_code == 200 and saved.json["display_name"] == "Workspace Tester", saved.json
        billing = client.post(OPS + "/profile", headers=headers(first), json={
            "billing_email": "finance@example.com", "company": "Example Labs Updated", "country": "Global",
        })
        assert billing.status_code == 200 and billing.json["display_name"] == "Workspace Tester"
        assert billing.json["billing_email"] == "finance@example.com"

        referrals = client.get(OPS + "/referrals", headers=headers(first))
        assert referrals.status_code == 200, referrals.json
        code = referrals.json["code"]
        applied = client.post(OPS + "/referrals/apply", headers=headers(second), json={"code": code})
        assert applied.status_code == 200, applied.json
        assert applied.json["referred_by"]["code"] == code
        duplicate = client.post(OPS + "/referrals/apply", headers=headers(second), json={"code": code})
        assert duplicate.status_code == 409
        own = client.post(OPS + "/referrals/apply", headers=headers(first), json={"code": code})
        assert own.status_code == 409
        tracked = client.get(OPS + "/referrals", headers=headers(first))
        assert tracked.json["referred_count"] == 1 and tracked.json["referred"][0]["user_id"] == second[1]

        grant = client.post(OPS + "/grants", headers=headers(first), json={
            "platform": "Example Channel", "audience": "12k subscribers",
            "link": "https://example.com/channel", "notes": "Workspace test application",
        })
        assert grant.status_code == 201, grant.json
        assert len(client.get(OPS + "/grants", headers=headers(first)).json["items"]) == 1
        assert client.post(OPS + "/grants", headers=headers(first), json={
            "platform": "Example Channel", "audience": "12k subscribers",
            "link": "https://example.com/channel", "notes": "Duplicate",
        }).status_code == 409

        gpu = client.post(OPS + "/gpu", headers=headers(first), json={
            "use_case": "Production inference capacity", "model": "deepseek/deepseek-v4.1-flash-uncensored",
            "monthly_budget_usd": "500", "notes": "Workspace test request",
        })
        assert gpu.status_code == 201, gpu.json
        assert client.get(OPS + "/gpu", headers=headers(first)).json["items"][0]["monthly_budget_usd"] == "500.00"

        limits = client.get(OPS + "/limits", headers=headers(first))
        assert limits.status_code == 200 and "flashapi-fixture" in limits.json["models"]
        assert limits.json["max_key_limit_usd"] == "10000.00" and limits.json["keys"] == []
        security = client.get(OPS + "/security", headers=headers(first))
        events = {row["event"] for row in security.json["events"]}
        assert {"profile.saved", "grant.application_submitted", "gpu.request_submitted"} <= events
        assert client.get(OPS + "/referrals", headers=headers(root)).status_code == 403

        order = client.post(OPS + "/orders", headers=headers(first), json={"units": 1, "method": "simulated"})
        assert order.status_code == 201, order.json
        settled = client.post(OPS + "/orders/" + order.json["order_id"] + "/settle", headers=headers(root), json={})
        assert settled.status_code == 200 and settled.json["state"] == "credited", settled.json
        created = client.post(OPS + "/keys", headers=headers(first), json={
            "name": "workspace-chat", "unlimited_quota": True, "limit_usd": "5",
            "expires_in_days": 0, "models": ["flashapi-fixture"],
        })
        assert created.status_code == 201, created.json
        key_id = created.json["id"]
        try:
            limits = client.get(OPS + "/limits", headers=headers(first))
            assert len(limits.json["keys"]) == 1 and limits.json["keys"][0]["models"] == ["flashapi-fixture"]
            chat = client.post(OPS + "/chat", headers=headers(first), json={
                "model": "flashapi-fixture", "key_id": key_id,
                "messages": [{"role": "user", "content": "Hello from the workspace fixture."}],
                "max_tokens": 32,
            })
            assert chat.status_code == 200, chat.json
            assert "fixture response" in chat.json["reply"]
            assert chat.json["usage"]["total_tokens"] == 40
            quota = gateway.api("/api/user/self", identity=first)["quota"]
            assert 0 < quota < 500000, quota
        finally:
            client.delete(OPS + "/keys/" + str(key_id), headers=headers(first))

    try:
        gateway.api("/api/user/auth/logout", identity=root, body={})
    except gateway.GatewayError:
        pass
    print("Workspace fixture: profile, referral application, creator grant, GPU request, limits, security events and authenticated chat through the model gateway passed.")


if __name__ == "__main__":
    main()
