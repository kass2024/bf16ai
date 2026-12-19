#!/usr/bin/env python3
"""Initialize a fresh New API instance through its private HTTP endpoint."""
import argparse
import contextlib
import json
import os
import secrets
import urllib.error
import urllib.request
from pathlib import Path


BASE = "http://127.0.0.1:8008"
HTTP = urllib.request.build_opener(urllib.request.HTTPCookieProcessor())
CREDENTIAL_FILE = Path("/root/.flashapi-admin.json")


def request(path, method="GET", data=None, access=None, user_id=None):
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    if access:
        headers["Authorization"] = f"Bearer {access}"
    if user_id:
        headers["New-Api-User"] = str(user_id)
    payload = None if data is None else json.dumps(data).encode()
    http = urllib.request.Request(BASE + path, headers=headers, data=payload, method=method)
    try:
        with HTTP.open(http, timeout=10) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        with contextlib.suppress(ValueError):
            return error.code, json.load(error)
        return error.code, {}


def check(path, method="GET", data=None, access=None, user_id=None):
    status, body = request(path, method, data, access, user_id)
    if status != 200 or not body.get("success"):
        raise SystemExit(f"{method} {path} failed (HTTP {status}, {body.get('message', 'no detail')})")
    return body.get("data")


def login(username, password):
    session = check("/api/user/login", "POST", {"username": username, "password": password})
    return session["access_token"], session["user"]["id"]


def set_option(name, value, authorization):
    check("/api/option/", "PUT", {"key": name, "value": value}, *authorization)


def bootstrap():
    setup = check("/api/setup")
    if not CREDENTIAL_FILE.exists():
        if setup["status"] or setup.get("root_init"):
            raise SystemExit("An administrator already exists. Preserve their credentials.")
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        with os.fdopen(os.open(CREDENTIAL_FILE, flags, 0o600), "w") as handle:
            json.dump({"username": "flashadmin", "password": secrets.token_urlsafe(24)}, handle)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
    if CREDENTIAL_FILE.is_symlink() or CREDENTIAL_FILE.stat().st_mode & 0o077:
        raise SystemExit("Refusing an administrator credential file accessible to other users.")
    credentials = json.loads(CREDENTIAL_FILE.read_text())
    if not setup["status"]:
        if setup.get("root_init"):
            login(**credentials)
        check(
            "/api/setup",
            "POST",
            dict(credentials, confirmPassword=credentials["password"], DemoSiteEnabled=False),
        )
    administrator = login(**credentials)
    check("/api/user/", access=administrator[0], user_id=administrator[1])
    return administrator


def smoke(administrator):
    username = "smoke" + secrets.token_hex(3)
    password = secrets.token_urlsafe(16)
    set_option("RegisterEnabled", "true", administrator)
    try:
        check("/api/user/register", "POST", {"username": username, "password": password})
        access, user_id = login(username, password)
        try:
            customer = check("/api/user/self", access=access, user_id=user_id)
            if customer["quota"] != 0:
                raise SystemExit("A new test customer received unexpected quota.")
            _, admin_result = request("/api/user/", access=access, user_id=user_id)
            if admin_result.get("success"):
                raise SystemExit("A standard customer could access administrator data.")
            token_req = {
                "name": "staging-smoke",
                "remain_quota": 500,
                "unlimited_quota": False,
                "expired_time": -1,
                "model_limits_enabled": True,
                "model_limits": "deepseek-flash",
            }
            check("/api/token/", "POST", token_req, access, user_id)
            items = check("/api/token/", access=access, user_id=user_id)["items"]
            token_id = next(item["id"] for item in items if item["name"] == token_req["name"])
            try:
                token_secret = check(f"/api/token/{token_id}/key", "POST", {}, access, user_id)["key"]
                if not token_secret.startswith("sk-"):
                    token_secret = "sk-" + token_secret
                code, body = request("/api/usage/token/", access=token_secret)
                if code != 200 or body.get("code") is not True:
                    raise SystemExit(f"A newly issued model token was rejected (HTTP {code}).")
            finally:
                check(f"/api/token/{token_id}", "DELETE", None, access, user_id)
            code, body = request("/api/usage/token/", access=token_secret)
            if code == 200 and body.get("code") is True:
                raise SystemExit("A revoked model token still had access.")
            print("Private registration, login, zero initial quota, role isolation, key issuance and revocation verified.")
        finally:
            check("/api/user/auth/logout", "POST", None, access, user_id)
    finally:
        set_option("RegisterEnabled", "false", administrator)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--smoke", action="store_true")
    args = parser.parse_args()
    if os.geteuid() != 0:
        raise SystemExit("Run on the VPS as root.")
    administrator = bootstrap()
    for name, value in (
        ("SystemName", "FlashAPI"),
        ("ServerAddress", "https://bf16.tech"),
        ("QuotaForNewUser", "0"),
        ("QuotaForInvitee", "0"),
        ("QuotaForInviter", "0"),
    ):
        set_option(name, value, administrator)
    set_option("RegisterEnabled", "false", administrator)
    if args.smoke:
        smoke(administrator)
    print("Administrator login verified. The bootstrap credential is readable only by root.")


if __name__ == "__main__":
    main()
