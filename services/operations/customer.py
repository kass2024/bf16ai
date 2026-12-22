"""Customer SaaS workspace: profile, referrals, grants, GPU requests, limits, security and chat."""
from decimal import Decimal, InvalidOperation
import json
import re
import secrets
import urllib.error
import urllib.request

from flask import abort

import gateway
import payments
import portal
import providers
from finance_math import QUOTA_PER_USD
from store import audit, transaction

EMAIL = re.compile(r"[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+")
URL = re.compile(r"https?://[^\s<>]{4,300}")
CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def _iso(value):
    return value.isoformat() if value is not None else None


def _text(value, name, minimum=0, maximum=160):
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise ValueError(f"Enter a valid {name}.")
    value = " ".join(value.split())
    if not minimum <= len(value) <= maximum or any(ord(char) < 32 for char in value):
        raise ValueError(f"Enter a valid {name}.")
    return value


def _profile_row(db, actor):
    return db.execute("SELECT * FROM flashops.customer_profile WHERE user_id=%s", (actor,)).fetchone()


def _profile_payload(actor, user, row):
    return {
        "user_id": actor,
        "username": user.get("username") or "",
        "email": user.get("email") or "",
        "display_name": row["display_name"] if row else "",
        "company": row["company"] if row else "",
        "country": row["country"] if row else "",
        "billing_email": row["billing_email"] if row else "",
        "created_at": _iso(row["created_at"]) if row else None,
        "updated_at": _iso(row["updated_at"]) if row else None,
    }


def profile(identity, user):
    with transaction() as db:
        row = _profile_row(db, identity[1])
        return _profile_payload(identity[1], user, row)


def save_profile(identity, user, data):
    if not isinstance(data, dict):
        raise ValueError("Enter the profile settings.")
    with transaction() as db:
        existing = _profile_row(db, identity[1])
        def pick(name, default=""):
            return data[name] if name in data else (existing[name] if existing else default)
        display_name = _text(pick("display_name"), "display name", 0, 80)
        company = _text(pick("company"), "company name", 0, 120)
        country = _text(pick("country"), "country", 0, 80)
        billing_email = _text(pick("billing_email"), "billing email", 0, 160)
        if billing_email and not EMAIL.fullmatch(billing_email):
            raise ValueError("Enter a valid billing email address.")
        row = db.execute(
            """INSERT INTO flashops.customer_profile (user_id,display_name,company,country,billing_email)
               VALUES (%s,%s,%s,%s,%s)
               ON CONFLICT (user_id) DO UPDATE SET display_name=EXCLUDED.display_name,
               company=EXCLUDED.company,country=EXCLUDED.country,billing_email=EXCLUDED.billing_email,
               updated_at=now() RETURNING *""",
            (identity[1], display_name, company, country, billing_email),
        ).fetchone()
        audit(db, "profile.saved", identity[1], "profile")
        return _profile_payload(identity[1], user, row)


def _ensure_code(db, actor):
    row = db.execute("SELECT code FROM flashops.referral_code WHERE user_id=%s", (actor,)).fetchone()
    if row:
        return row["code"]
    for _ in range(8):
        code = "FL" + "".join(secrets.choice(CODE_ALPHABET) for _ in range(8))
        if db.execute("SELECT 1 FROM flashops.referral_code WHERE code=%s", (code,)).fetchone():
            continue
        row = db.execute(
            """INSERT INTO flashops.referral_code (code,user_id) VALUES (%s,%s)
               ON CONFLICT (user_id) DO NOTHING RETURNING code""",
            (code, actor),
        ).fetchone()
        if row:
            audit(db, "referral.code_created", actor, code)
            return row["code"]
        existing = db.execute("SELECT code FROM flashops.referral_code WHERE user_id=%s", (actor,)).fetchone()
        if existing:
            return existing["code"]
    raise RuntimeError("Could not create a referral code.")


def _referral_payload(db, actor):
    code = _ensure_code(db, actor)
    claims = db.execute(
        """SELECT r.referred_user_id,r.status,r.created_at,u.username
           FROM flashops.referral_claim r LEFT JOIN public.users u ON u.id=r.referred_user_id
           WHERE r.referrer_user_id=%s ORDER BY r.created_at DESC LIMIT 50""",
        (actor,),
    ).fetchall()
    own = db.execute(
        """SELECT r.code,r.status,r.created_at,u.username AS referrer
           FROM flashops.referral_claim r LEFT JOIN public.users u ON u.id=r.referrer_user_id
           WHERE r.referred_user_id=%s""",
        (actor,),
    ).fetchone()
    return {
        "code": code,
        "link": "https://bf16.tech/register?ref=" + code,
        "referred_count": len(claims),
        "referred": [
            {"user_id": row["referred_user_id"], "username": row["username"] or "Customer",
             "status": row["status"], "created_at": _iso(row["created_at"])}
            for row in claims
        ],
        "referred_by": None if not own else {
            "code": own["code"], "status": own["status"],
            "referrer": own["referrer"] or "Customer", "created_at": _iso(own["created_at"]),
        },
    }


def referrals(actor):
    with transaction() as db:
        return _referral_payload(db, actor)


def apply_referral(actor, data):
    if not isinstance(data, dict):
        raise ValueError("Enter a referral code.")
    code = _text(data.get("code"), "referral code", 6, 16).upper()
    if not re.fullmatch(r"[A-Z0-9]{6,16}", code):
        raise ValueError("Enter a valid referral code.")
    with transaction() as db:
        referrer = db.execute("SELECT user_id FROM flashops.referral_code WHERE code=%s", (code,)).fetchone()
        if not referrer:
            abort(404, "Referral code was not found.")
        if referrer["user_id"] == actor:
            abort(409, "You cannot apply your own referral code.")
        if db.execute("SELECT 1 FROM flashops.referral_claim WHERE referred_user_id=%s", (actor,)).fetchone():
            abort(409, "A referral code is already recorded for this account.")
        if db.execute(
            "SELECT 1 FROM flashops.payment_order WHERE user_id=%s AND state IN ('credited','verified') LIMIT 1",
            (actor,),
        ).fetchone():
            abort(409, "Referral codes can only be applied before your first credited top-up.")
        db.execute(
            "INSERT INTO flashops.referral_claim (referred_user_id,referrer_user_id,code) VALUES (%s,%s,%s)",
            (actor, referrer["user_id"], code),
        )
        audit(db, "referral.applied", actor, code)
        return _referral_payload(db, actor)


def creator_grants(actor):
    with transaction() as db:
        rows = db.execute(
            """SELECT id,platform,audience,link,notes,status,created_at
               FROM flashops.creator_grant_application WHERE user_id=%s
               ORDER BY created_at DESC,id DESC LIMIT 20""",
            (actor,),
        ).fetchall()
        return [
            {"id": row["id"], "platform": row["platform"], "audience": row["audience"], "link": row["link"],
             "notes": row["notes"], "status": row["status"], "created_at": _iso(row["created_at"])}
            for row in rows
        ]


def apply_grant(actor, data):
    if not isinstance(data, dict):
        raise ValueError("Enter the creator grant application.")
    platform = _text(data.get("platform"), "platform", 2, 80)
    audience = _text(data.get("audience"), "audience", 2, 120)
    link = _text(data.get("link"), "content link", 8, 300)
    notes = _text(data.get("notes"), "notes", 0, 1000)
    if not URL.fullmatch(link):
        raise ValueError("Enter a full http(s) link to your public work.")
    with transaction() as db:
        if db.execute(
            """SELECT 1 FROM flashops.creator_grant_application WHERE user_id=%s
               AND status IN ('submitted','reviewing') LIMIT 1""",
            (actor,),
        ).fetchone():
            abort(409, "You already have an open creator grant application.")
        row = db.execute(
            """INSERT INTO flashops.creator_grant_application (user_id,platform,audience,link,notes)
               VALUES (%s,%s,%s,%s,%s) RETURNING id""",
            (actor, platform, audience, link, notes),
        ).fetchone()
        audit(db, "grant.application_submitted", actor, str(row["id"]), platform)
    return {"created_id": row["id"], "applications": creator_grants(actor)}


def gpu_requests(actor):
    with transaction() as db:
        rows = db.execute(
            """SELECT id,use_case,model,monthly_budget_usd,notes,status,created_at
               FROM flashops.gpu_request WHERE user_id=%s ORDER BY created_at DESC,id DESC LIMIT 20""",
            (actor,),
        ).fetchall()
        return [
            {"id": row["id"], "use_case": row["use_case"], "model": row["model"],
             "monthly_budget_usd": format(row["monthly_budget_usd"], "f") if row["monthly_budget_usd"] is not None else None,
             "notes": row["notes"], "status": row["status"], "created_at": _iso(row["created_at"])}
            for row in rows
        ]


def request_gpu(actor, data):
    if not isinstance(data, dict):
        raise ValueError("Enter the dedicated GPU request.")
    use_case = _text(data.get("use_case"), "use case", 5, 500)
    model = _text(data.get("model"), "model preference", 0, 80)
    notes = _text(data.get("notes"), "notes", 0, 1000)
    raw_budget = data.get("monthly_budget_usd")
    budget = None
    if raw_budget not in (None, ""):
        if isinstance(raw_budget, bool):
            raise ValueError("Enter a valid monthly budget in USD.")
        try:
            budget = Decimal(str(raw_budget))
        except InvalidOperation as error:
            raise ValueError("Enter a valid monthly budget in USD.") from error
        if not budget.is_finite() or not 0 <= budget <= Decimal("1000000"):
            raise ValueError("Enter a valid monthly budget in USD.")
        budget = budget.quantize(Decimal("0.01"))
    with transaction() as db:
        row = db.execute(
            """INSERT INTO flashops.gpu_request (user_id,use_case,model,monthly_budget_usd,notes)
               VALUES (%s,%s,%s,%s,%s) RETURNING id""",
            (actor, use_case, model, budget, notes),
        ).fetchone()
        audit(db, "gpu.request_submitted", actor, str(row["id"]), use_case[:60])
    return {"created_id": row["id"], "requests": gpu_requests(actor)}


def limits(identity):
    with transaction() as db:
        catalog = portal.published_models(db)
    keys = portal.list_keys(identity)
    return {
        "packages": list(payments.PACKAGES),
        "max_key_limit_usd": "10000.00",
        "max_expiry_days": 3650,
        "max_output_tokens": providers.MAX_OUTPUT_TOKENS,
        "max_messages": providers.MAX_MESSAGES,
        "max_prompt_bytes": providers.MAX_PROMPT_BYTES,
        "models": [row["model"] for row in catalog],
        "keys": [
            {
                "id": key["id"], "name": key["name"], "status": key["status"],
                "unlimited_quota": key["unlimited_quota"],
                "remaining_usd": None if key["unlimited_quota"] else format(
                    Decimal(key["remain_quota"]) / QUOTA_PER_USD, "f"
                ),
                "used_usd": format(Decimal(key["used_quota"]) / QUOTA_PER_USD, "f"),
                "expired_time": key["expired_time"],
                "models": [item for item in key["model_limits"].split(",") if item] if key["model_limits_enabled"] else [],
            }
            for key in keys
        ],
    }


def security(identity):
    with transaction() as db:
        rows = db.execute(
            """SELECT id,event,subject,reference,occurred_at FROM flashops.audit
               WHERE actor=%s ORDER BY occurred_at DESC,id DESC LIMIT 60""",
            (identity[1],),
        ).fetchall()
    keys = portal.list_keys(identity)
    return {
        "events": [
            {"id": row["id"], "event": row["event"], "subject": row["subject"],
             "reference": row["reference"], "occurred_at": _iso(row["occurred_at"])}
            for row in rows
        ],
        "keys": [
            {"id": key["id"], "name": key["name"], "status": key["status"],
             "models": [item for item in key["model_limits"].split(",") if item] if key["model_limits_enabled"] else []}
            for key in keys
        ],
    }


def chat(identity, data):
    if not isinstance(data, dict):
        abort(400, "Enter a chat request.")
    model = data.get("model")
    if not isinstance(model, str) or not model:
        abort(400, "Choose a model for chat.")
    raw_messages = data.get("messages")
    if not isinstance(raw_messages, list) or not 1 <= len(raw_messages) <= 40:
        abort(400, "Enter between 1 and 40 chat messages.")
    messages = []
    total = 0
    for item in raw_messages:
        if not isinstance(item, dict):
            abort(400, "Chat messages are invalid.")
        role = item.get("role")
        content = item.get("content")
        if role not in {"system", "user", "assistant"} or not isinstance(content, str) or not content.strip():
            abort(400, "Chat messages need a role and text.")
        if len(content) > 24000 or total + len(content) > 48000:
            abort(400, "The chat conversation is too long.")
        total += len(content)
        messages.append({"role": role, "content": content})
    max_tokens = data.get("max_tokens", 512)
    if type(max_tokens) is not int or not 1 <= max_tokens <= 2048:
        abort(400, "Choose a response size between 1 and 2048 tokens.")
    with transaction() as db:
        catalog = {row["model"] for row in portal.published_models(db)}
    if model not in catalog:
        abort(404, "That model is not published.")
    keys = [key for key in portal.list_keys(identity) if key["status"] == 1]
    if not keys:
        abort(409, "Create an active API key before using Chat.")
    selected = None
    key_id = data.get("key_id")
    if key_id is not None:
        if type(key_id) is not int:
            abort(400, "Choose an active API key.")
        selected = next((key for key in keys if key["id"] == key_id), None)
        if selected is None:
            abort(409, "Choose an active API key that belongs to your account.")
    else:
        selected = keys[0]
    revealed = gateway.api(f"/api/token/{selected['id']}/key", identity=identity, body={})
    key = revealed.get("key") if isinstance(revealed, dict) else None
    if not isinstance(key, str) or not key:
        abort(502, "The gateway did not return the API key for chat.")
    if not key.startswith("sk-"):
        key = "sk-" + key
    payload = json.dumps({
        "model": model, "messages": messages, "stream": False, "max_tokens": max_tokens,
    }).encode()
    request = urllib.request.Request(
        gateway.GATEWAY + "/v1/chat/completions", data=payload,
        headers={
            "Authorization": "Bearer " + key, "Content-Type": "application/json",
            "Accept": "application/json", "User-Agent": "FlashAPI-Portal",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=90) as response:
            raw = response.read(1_500_000)
    except urllib.error.HTTPError as error:
        raw = error.read(50_000)
        try:
            detail = json.loads(raw)
            message = detail.get("error", {}).get("message") if isinstance(detail, dict) else None
        except ValueError:
            message = None
        abort(error.code if 400 <= error.code <= 429 else 502, message or "The model gateway rejected the chat request.")
    except (OSError, ValueError):
        abort(502, "The model gateway could not be reached.")
    try:
        result = json.loads(raw)
    except ValueError:
        abort(502, "The model returned an invalid response.")
    choices = result.get("choices") if isinstance(result, dict) else None
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        abort(502, "The model returned an empty response.")
    message = choices[0].get("message") if isinstance(choices[0].get("message"), dict) else {}
    reply = message.get("content")
    if not isinstance(reply, str):
        reply = ""
    usage = result.get("usage") if isinstance(result.get("usage"), dict) else {}
    return {
        "model": model,
        "key_id": selected["id"],
        "reply": reply,
        "reasoning": message.get("reasoning_content") if isinstance(message.get("reasoning_content"), str) else "",
        "usage": {
            key: usage[key] for key in ("prompt_tokens", "completion_tokens", "total_tokens")
            if isinstance(usage.get(key), int)
        },
    }
