"""Private FlashAPI administration and customer payment views."""
import base64
import hmac
import os
import re
from datetime import datetime, timezone
from decimal import Decimal
from functools import wraps

from cryptography.fernet import Fernet
from flask import Flask, abort, jsonify, request, render_template
from psycopg.errors import UniqueViolation
from werkzeug.exceptions import HTTPException

import finance
import finance_reports
import gateway
import payments
import portal
import providers
from store import audit, transaction

app = Flask(__name__, static_url_path="/flashapi/assets")
app.config["MAX_CONTENT_LENGTH"] = 4 * 1024 * 1024
MODE = providers.MODE
CIPHER = Fernet(base64.urlsafe_b64encode(bytes.fromhex(os.environ["OPS_ENCRYPTION_KEY"])))
RELAY = os.environ["OPS_RELAY_TOKEN"]
if len(RELAY) < 40:
    raise RuntimeError("Operations relay key is too short.")


@app.after_request
def secure(response):
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    if request.path.startswith("/flashapi/"):
        response.headers["Cache-Control"] = "no-store"
        response.headers["Content-Security-Policy"] = (
            "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; "
            "frame-ancestors 'none'; form-action 'self'; base-uri 'none'"
        )
    return response


@app.errorhandler(HTTPException)
def http_error(error):
    return jsonify(error={"message": error.description, "type": "flashapi_error"}), error.code


@app.errorhandler(gateway.GatewayError)
def gateway_error(error):
    return jsonify(error={"message": str(error)}), 502


@app.errorhandler(UniqueViolation)
def duplicate(_error):
    return jsonify(error={"message": "This identifier or receipt is already assigned."}), 409


@app.errorhandler(ValueError)
def validation_error(error):
    return jsonify(error={"message": str(error)}), 400


def same_origin():
    origin = request.headers.get("Origin")
    if origin not in {"http://localhost:8008", "http://127.0.0.1:8008", "https://bf16.tech"}:
        abort(403, "The request did not come from the FlashAPI console.")


def json_body():
    same_origin()
    if not request.is_json:
        abort(415)
    body = request.get_json()
    if not isinstance(body, dict):
        abort(400, "Expected a JSON object.")
    return body


def authenticated(root=False):
    def decorate(function):
        @wraps(function)
        def wrapped(*args, **kwargs):
            token = request.headers.get("Authorization", "").removeprefix("Bearer ")
            identifier = request.headers.get("New-Api-User", "")
            if not 20 <= len(token) <= 5000 or not identifier.isdigit():
                abort(401, "Sign in to FlashAPI.")
            identity = (token, int(identifier))
            try:
                user = gateway.api("/api/user/self", identity=identity)
            except gateway.GatewayError:
                abort(401, "The FlashAPI session has expired.")
            if not user or user.get("id") != identity[1]:
                abort(401, "The FlashAPI session is invalid.")
            if root and user.get("role") != 100:
                abort(403, "FlashAPI root access is required.")
            return function(identity, user, *args, **kwargs)
        return wrapped
    return decorate


@app.get("/healthz")
def health():
    with transaction() as db:
        if db.execute("SELECT install_mode FROM flashops.launch_gate").fetchone()["install_mode"] != MODE:
            abort(503, "The configured mode does not match the database.")
    return jsonify(healthy=True, mode=MODE)


@app.get("/flashapi/login")
def login_page():
    return render_template("login.html", mode=MODE)


@app.get("/flashapi/admin")
def admin_page():
    return render_template("console.html", admin=True, mode=MODE)


@app.get("/flashapi/wallet")
def wallet_page():
    return render_template("portal.html", mode=MODE)


def customer(user):
    if user.get("role") != 1:
        abort(403, "Use a customer account for the wallet console.")
    return user


@app.get("/flashapi/api/catalog")
def public_catalog():
    with transaction() as db:
        return jsonify(portal.catalog(db))


@app.get("/flashapi/api/portal")
@authenticated()
def customer_portal(_identity, user):
    customer(user)
    with transaction() as db:
        return jsonify(portal.overview(db, user))


@app.get("/flashapi/api/keys")
@authenticated()
def customer_keys(identity, user):
    customer(user)
    return jsonify(items=portal.list_keys(identity))


@app.post("/flashapi/api/keys")
@authenticated()
def create_customer_key(identity, user):
    customer(user)
    return jsonify(portal.create_key(identity, identity[1], json_body())), 201


@app.post("/flashapi/api/keys/<int:token_id>/reveal")
@authenticated()
def reveal_customer_key(identity, user, token_id):
    customer(user)
    json_body()
    return jsonify(portal.reveal_key(identity, identity[1], token_id))


@app.delete("/flashapi/api/keys/<int:token_id>")
@authenticated()
def revoke_customer_key(identity, user, token_id):
    customer(user)
    same_origin()
    return jsonify(portal.revoke_key(identity, identity[1], token_id))


@app.get("/gate")
def gate():
    if MODE == "commercial":
        with transaction() as db:
            if db.execute("SELECT commercial_enabled AND install_mode='commercial' AS ready FROM flashops.launch_gate").fetchone()["ready"]:
                return "", 204
    abort(403, "Commercial access is closed.")


EMAIL_ADDRESS = re.compile(r"[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+")
SMTP_HOST = re.compile(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+")


def gateway_options(identity):
    options = gateway.api("/api/option/", identity=identity) or []
    return {
        item["key"]: item["value"]
        for item in options
        if isinstance(item, dict) and isinstance(item.get("key"), str)
    }


def stored_smtp_token(identity):
    token = gateway_options(identity).get("SMTPToken") or ""
    if not token:
        with transaction() as db:
            row = db.execute("SELECT value FROM public.options WHERE key='SMTPToken'").fetchone()
            token = row["value"] if row and isinstance(row["value"], str) else ""
    return token


@app.get("/flashapi/api/email")
@authenticated(root=True)
def email_settings(identity, _user):
    values = gateway_options(identity)
    try:
        port = int(values.get("SMTPPort") or 0)
    except (TypeError, ValueError):
        port = 0
    return jsonify(
        host=values.get("SMTPServer", ""),
        port=port,
        secure=values.get("SMTPSSLEnabled") == "true",
        starttls=values.get("SMTPStartTLSEnabled") == "true",
        username=values.get("SMTPAccount", ""),
        from_address=values.get("SMTPFrom", ""),
        system_name=values.get("SystemName", "FlashAPI"),
        has_password=bool(stored_smtp_token(identity)),
        verification=values.get("EmailVerificationEnabled") == "true",
    )


@app.post("/flashapi/api/email")
@authenticated(root=True)
def save_email_settings(identity, _user):
    data = json_body()
    host = data.get("host")
    host = host.strip() if isinstance(host, str) else ""
    username = data.get("username")
    username = username.strip() if isinstance(username, str) else ""
    from_address = data.get("from_address")
    from_address = from_address.strip() if isinstance(from_address, str) else ""
    system_name = data.get("system_name")
    system_name = system_name.strip() if isinstance(system_name, str) else ""
    port = data.get("port")
    password = data.get("password")
    secure = data.get("secure")
    starttls = data.get("starttls")
    verification = data.get("verification")
    if not host or len(host) > 255 or not SMTP_HOST.fullmatch(host):
        abort(400, "Enter a valid SMTP host name.")
    if type(port) is not int or not 1 <= port <= 65535:
        abort(400, "Enter a valid SMTP port.")
    if not EMAIL_ADDRESS.fullmatch(username) or not EMAIL_ADDRESS.fullmatch(from_address):
        abort(400, "Enter valid SMTP account and From email addresses.")
    if not 1 <= len(system_name) <= 60 or any(ord(char) < 32 for char in system_name):
        abort(400, "Enter a short sender display name.")
    if any(type(value) is not bool for value in (secure, starttls, verification)):
        abort(400, "Choose TLS, STARTTLS and verification settings.")
    if secure and starttls:
        abort(400, "Use either implicit TLS or STARTTLS, not both.")
    if password is None:
        password = ""
    if not isinstance(password, str) or len(password) > 200 or re.search(r"[\r\n]", password):
        abort(400, "Enter a valid SMTP password.")
    values = {
        "EmailProvider": "smtp",
        "SMTPServer": host,
        "SMTPPort": str(port),
        "SMTPAccount": username,
        "SMTPFrom": from_address,
        "SMTPSSLEnabled": "true" if secure else "false",
        "SMTPStartTLSEnabled": "true" if starttls else "false",
        "EmailVerificationEnabled": "true" if verification else "false",
        "SystemName": system_name,
    }
    token = password or stored_smtp_token(identity)
    if not token:
        abort(409, "Enter the SMTP password for the first setup.")
    values["SMTPToken"] = token
    with transaction() as db:
        for key, value in values.items():
            gateway.update_option(identity, key, value)
        audit(db, "email.smtp_saved", identity[1], host)
    return jsonify(updated=True, has_password=True, verification=verification)


@app.post("/flashapi/api/deepseek/account")
@authenticated(root=True)
def save_deepseek_account(identity, _user):
    data = json_body()
    base = data.get("base_url") or "https://api.deepseek.com"
    providers.origin(base)
    key = data.get("api_key")
    if not isinstance(key, str) or not 20 <= len(key) <= 2048 or re.search(r"[\r\n\s]", key):
        abort(400, "Enter the DeepSeek main account API key.")
    secret = CIPHER.encrypt(key.encode())
    with transaction() as db:
        rows = db.execute(
            """UPDATE flashops.provider
               SET secret=%s, base_url=%s, last_result='unverified', last_checked_at=NULL,
                   requests_remaining=0, allow_until=NULL, approval_reference=NULL, updated_at=now()
               WHERE kind='openai' AND (slug LIKE 'deepseek%%'
                     OR lower(coalesce(base_url,'')) LIKE 'https://api.deepseek.com%%')
               RETURNING slug""",
            (secret, base),
        ).fetchall()
        if not rows:
            abort(404, "No DeepSeek provider route is configured.")
        slugs = sorted(row["slug"] for row in rows)
        audit(db, "provider.deepseek_account_saved", identity[1], ",".join(slugs))
    return jsonify(slugs=slugs, base_url=base, has_key=True)


@app.get("/flashapi/api/status")
@authenticated()
def portal_status(identity, user):
    admin = user["role"] == 100
    with transaction() as db:
        orders = db.execute(
            """SELECT order_id,user_id,method,kes_minor,wallet_units,state,receipt,created_at
               FROM flashops.payment_order WHERE mode=%s AND (%s OR user_id=%s)
               ORDER BY created_at DESC LIMIT 40""", (MODE, admin, identity[1]),
        ).fetchall()
        routes = settings = metrics = None
        if admin:
            routes = db.execute(
                """SELECT slug,kind,display_name,base_url,secret IS NOT NULL AS has_key,model,upstream_model,
                          wholesale_input,wholesale_cached,wholesale_output,retail_input,retail_cached,retail_output,
                          native_channel_id,pricing_applied,commercial_reference,allow_until,requests_remaining,
                          last_result,last_checked_at FROM flashops.provider ORDER BY slug"""
            ).fetchall()
            settings = db.execute("SELECT * FROM flashops.launch_gate").fetchone()
            metrics = db.execute(
                """SELECT provider_slug,kind,count(*) AS requests,count(*) FILTER (WHERE NOT measured) AS missing_usage,
                          sum(prompt_tokens) AS input_tokens,sum(completion_tokens) AS output_tokens,
                          sum(estimated_wholesale_usd) AS estimated_wholesale_usd,sum(list_retail_usd) AS list_retail_usd
                   FROM flashops.provider_usage WHERE mode=%s AND recorded_at>now()-interval '7 days'
                   GROUP BY provider_slug,kind ORDER BY provider_slug""", (MODE,)
            ).fetchall()
            gateway_totals = db.execute(
                """SELECT p.slug, coalesce(sum(l.quota),0) AS billed_quota
                   FROM flashops.provider p LEFT JOIN public.logs l
                   ON l.channel_id=p.native_channel_id AND l.type=2
                   AND l.created_at >= extract(epoch FROM now()-interval '7 days')::bigint
                   GROUP BY p.slug"""
            ).fetchall()
            billed = {row["slug"]: row["billed_quota"] for row in gateway_totals}
            for row in metrics:
                row["billed_quota"] = billed.get(row["provider_slug"], 0)
    return jsonify(mode=MODE, username=user["username"], quota=user["quota"], admin=admin, orders=orders,
                   providers=routes, commercial=settings, analytics=metrics, packages=payments.PACKAGES)



@app.get("/flashapi/api/finance")
@authenticated(root=True)
def financial_report(_identity, _user):
    scope = request.args.get("scope") or MODE
    if scope not in {"testing", "commercial"}:
        abort(400, "Choose the testing or commercial report scope.")
    return jsonify(finance_reports.report(scope, request.args.get("period", "daily"), request.args.get("date")))


@app.post("/flashapi/api/finance/<action>")
@authenticated(root=True)
def finance_action(identity, _user, action):
    data = json_body()
    actor = identity[1]
    if action == "rates":
        return jsonify(finance.save_rate(actor, data)), 201
    if action == "fx":
        return jsonify(finance.fx_update(actor, data)), 201
    if action == "entry":
        return jsonify(finance.add_entry(actor, MODE, data)), 201
    if action == "statements":
        return jsonify(finance.import_statements(actor, MODE, data)), 201
    if action == "thresholds":
        finance.configure(actor, data)
    elif action == "calendar":
        finance.calendar_update(actor, data)
    else:
        abort(404)
    return jsonify(updated=True)


@app.post("/flashapi/api/providers")
@authenticated(root=True)
def save_provider(identity, _user):
    data = json_body()
    slug = str(data.get("slug") or "")
    model = str(data.get("model") or "")
    upstream = str(data.get("upstream_model") or model)
    display = str(data.get("display_name") or "").strip()
    kind = data.get("kind")
    if not (providers.SLUG.fullmatch(slug) and providers.MODEL_ID.fullmatch(model)
            and providers.MODEL_ID.fullmatch(upstream) and 1 <= len(display) <= 80):
        abort(400, "Enter a valid provider name, route slug and model identifiers.")
    if kind not in {"fixture", "openai"} or (kind == "fixture" and MODE != "testing"):
        abort(400, "This provider type is unavailable in this mode.")
    base = data.get("base_url") if kind == "openai" else None
    if kind == "openai":
        providers.origin(base)
    key = data.get("api_key")
    if key is not None and (not isinstance(key, str) or len(key) > 2048 or re.search(r"[\r\n\s]", key)):
        abort(400, "Enter a valid upstream API key.")
    secret = CIPHER.encrypt(key.encode()) if key else None
    floor = Decimal("0.000001")
    prices = (
        providers.numeric(data.get("wholesale_input")), providers.numeric(data.get("wholesale_cached")),
        providers.numeric(data.get("wholesale_output")), providers.numeric(data.get("retail_input"), floor),
        providers.numeric(data.get("retail_cached")), providers.numeric(data.get("retail_output"), floor),
    )
    requires_new_key = False
    with transaction() as db:
        previous = db.execute("SELECT * FROM flashops.provider WHERE slug=%s FOR UPDATE", (slug,)).fetchone()
        revision = finance.current_revision(db, slug) if previous else None
        if revision:
            peak = tuple(Decimal(revision["peak"][field]) for field in finance.TOKEN_FIELDS)
            retail = tuple(Decimal(revision["retail"][field]) for field in finance.TOKEN_FIELDS)
            if prices != peak + retail:
                abort(409, "Use Financial management to change this model's versioned rates.")
        elif kind == "openai" and any(sell < cost for sell,cost in zip(prices[3:],prices[:3])):
            abort(409, "Retail prices must cover wholesale token costs.")
        if previous and (previous["kind"] != kind or previous["model"] != model):
            abort(409, "Use a new slug to change the provider type or public model ID.")
        requires_new_key = previous and previous["base_url"] != base
        credential = secret if requires_new_key or secret or not previous else previous["secret"]
        db.execute(
            """INSERT INTO flashops.provider
               (slug,kind,display_name,base_url,secret,model,upstream_model,
                wholesale_input,wholesale_cached,wholesale_output,retail_input,retail_cached,retail_output)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
               ON CONFLICT (slug) DO UPDATE SET
               display_name=EXCLUDED.display_name,base_url=EXCLUDED.base_url,secret=EXCLUDED.secret,
               upstream_model=EXCLUDED.upstream_model,wholesale_input=EXCLUDED.wholesale_input,
               wholesale_cached=EXCLUDED.wholesale_cached,wholesale_output=EXCLUDED.wholesale_output,
               retail_input=EXCLUDED.retail_input,retail_cached=EXCLUDED.retail_cached,retail_output=EXCLUDED.retail_output,
               pricing_applied=false,requests_remaining=0,allow_until=NULL,approval_reference=NULL,
               commercial_reference=CASE WHEN %s THEN NULL ELSE flashops.provider.commercial_reference END,
               last_result='unverified',last_checked_at=NULL,updated_at=now()""",
            (slug, kind, display, base, credential, model, upstream, *prices,
             bool(previous and (requires_new_key or secret or previous["upstream_model"] != upstream))),
        )
        audit(db, "provider.saved", identity[1], slug)
    return jsonify(slug=slug, pricing_applied=False)


@app.post("/flashapi/api/providers/<slug>/publish")
@authenticated(root=True)
def publish_provider(identity, _user, slug):
    json_body()
    with transaction() as db:
        db.execute("SELECT pg_advisory_xact_lock(2026121903)")
        provider = db.execute("SELECT * FROM flashops.provider WHERE slug=%s FOR UPDATE", (slug,)).fetchone()
        if not provider:
            abort(404)
        if provider["pricing_applied"]:
            return jsonify(channel_id=provider["native_channel_id"], pricing_applied=True)
        gateway.apply_price(identity, provider["model"], provider["retail_input"], provider["retail_cached"], provider["retail_output"])
        base = "http://operations:8080/providers/" + slug
        name = "FlashAPI " + slug
        found = db.execute(
            "SELECT id FROM public.channels WHERE name=%s AND base_url=%s AND models=%s",
            (name, base, provider["model"]),
        ).fetchall()
        if len(found) > 1:
            abort(409, "More than one matching native gateway channel exists.")
        if found:
            channel_id = found[0]["id"]
        elif provider["native_channel_id"]:
            abort(409, "The existing FlashAPI gateway channel was changed. Review it before republishing.")
        else:
            result = gateway.api("/api/channel/", identity=identity, body={"mode": "single", "channel": {
                "type": 1, "name": name, "key": RELAY, "base_url": base, "models": provider["model"],
                "group": "default", "status": 1, "auto_ban": 0, "priority": 1, "weight": 1,
            }})
            channel_id = result["id"]
        db.execute(
            "UPDATE flashops.provider SET pricing_applied=true,native_channel_id=%s WHERE slug=%s",
            (channel_id, slug),
        )
        audit(db, "provider.published_private", identity[1], slug)
    return jsonify(channel_id=channel_id, pricing_applied=True)


@app.post("/flashapi/api/providers/<slug>/authorization")
@authenticated(root=True)
def authorize_provider(identity, _user, slug):
    data = json_body()
    if data.get("action") == "revoke":
        with transaction() as db:
            db.execute("""UPDATE flashops.provider SET requests_remaining=0,allow_until=NULL,
                          approval_reference=NULL,commercial_reference=NULL WHERE slug=%s""", (slug,))
            audit(db, "provider.authorization_revoked", identity[1], slug)
        return jsonify(updated=True)
    reference = str(data.get("reference") or "").strip()
    if not 8 <= len(reference) <= 120:
        abort(400, "Record the operator approval or commercial permission reference.")
    with transaction() as db:
        if data.get("action") == "commercial":
            updated = db.execute(
                """UPDATE flashops.provider SET commercial_reference=%s
                   WHERE slug=%s AND kind='openai' RETURNING slug""", (reference, slug)
            ).fetchone()
        else:
            count, minutes = data.get("requests"), data.get("minutes")
            if (data.get("action") != "spend" or data.get("accept_charges") is not True or type(count) is not int
                    or type(minutes) is not int or not 1 <= count <= 1000 or not 1 <= minutes <= 180):
                abort(400, "Confirm upstream charges and enter a bounded request count and expiry.")
            updated = db.execute(
                """UPDATE flashops.provider SET requests_remaining=%s,allow_until=now()+(%s*interval '1 minute'),
                   approval_reference=%s WHERE slug=%s AND kind='openai' AND secret IS NOT NULL RETURNING slug""",
                (count, minutes, reference, slug),
            ).fetchone()
        if not updated:
            abort(409, "Save the provider and its key before authorizing requests.")
        audit(db, "provider." + data["action"] + "_authorized", identity[1], slug, reference)
    return jsonify(updated=True)


@app.post("/flashapi/api/commercial")
@authenticated(root=True)
def commercial(identity, _user):
    data = json_body()
    action = data.get("action")
    reference = str(data.get("reference") or "").strip()
    if action not in {"enable", "close"}:
        abort(400, "Choose enable or close.")
    if action == "enable" and (
        MODE != "commercial" or os.environ.get("OPS_COMMERCIAL_INSTANCE") != "true"
        or data.get("confirm_commercial") is not True or not 8 <= len(reference) <= 120
    ):
        abort(403, "A separate commercial deployment and recorded approval are required.")
    with transaction() as db:
        gate_state = db.execute("SELECT install_mode FROM flashops.launch_gate FOR UPDATE").fetchone()
        if action == "enable" and gate_state["install_mode"] != "commercial":
            abort(403, "Testing data cannot be opened for commercial access.")
        if action == "close":
            db.execute("UPDATE flashops.launch_gate SET commercial_enabled=false,paid_payments_enabled=false,changed_at=now(),changed_by=%s", (identity[1],))
            audit(db, "commercial.closed", identity[1], MODE)
        else:
            candidate = db.execute(
                "SELECT slug FROM flashops.provider WHERE commercial_reference IS NOT NULL AND pricing_applied=true AND secret IS NOT NULL LIMIT 1"
            ).fetchone()
            if not candidate:
                abort(409, "Record a provider's commercial permission and apply its pricing first.")
            configured = data.get("confirm_payments") is True and os.environ.get("OPS_LIVE_PAYMENTS") == "true"
            gateway.update_option(identity, "EmailVerificationEnabled", "true")
            gateway.update_option(identity, "RegisterEnabled", "true")
            db.execute(
                """UPDATE flashops.launch_gate SET commercial_enabled=true,commercial_reference=%s,
                   paid_payments_enabled=%s,changed_at=now(),changed_by=%s""",
                (reference, configured, identity[1]),
            )
            audit(db, "commercial.opened", identity[1], MODE, reference)
    if action == "close":
        gateway.update_option(identity, "RegisterEnabled", "false")
    return jsonify(updated=True)


@app.post("/flashapi/api/orders")
@authenticated()
def order(identity, user):
    if user.get("role") != 1:
        abort(403, "Use a customer account to place wallet orders.")
    data = json_body()
    return jsonify(payments.create_order(identity[1], data.get("units"), data.get("method"))), 201


@app.post("/flashapi/api/orders/<order_id>/initiate")
@authenticated()
def initiate(identity, _user, order_id):
    return jsonify(payments.initiate(order_id, identity[1], json_body().get("mobile")))


@app.post("/flashapi/api/orders/<order_id>/settle")
@authenticated(root=True)
def settle(identity, _user, order_id):
    data = json_body()
    return jsonify(payments.settle(order_id, identity, data.get("receipt"), data.get("evidence")))


@app.post("/flashapi/api/orders/<order_id>/refund-record")
@authenticated(root=True)
def record_refund(identity, _user, order_id):
    return jsonify(payments.record_refund(order_id, identity[1], json_body().get("reference")))


@app.post("/flashapi/mpesa/callback/<token>")
def callback(token):
    payload = request.get_json(silent=True)
    if payload:
        payments.note_callback(token, payload)
    return jsonify(ResultCode=0, ResultDesc="Accepted")


@app.post("/providers/<slug>/v1/chat/completions")
def provider_chat(slug):
    if not hmac.compare_digest(request.headers.get("Authorization", ""), "Bearer " + RELAY):
        abort(401, "Private provider route.")
    body = request.get_json()
    if not isinstance(body, dict):
        abort(400, "Expected an OpenAI chat completion object.")
    return providers.relay(slug, body, CIPHER)
