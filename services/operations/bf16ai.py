"""bf16.ai uncensored-model account settings, catalog sync and balance checks."""
from decimal import Decimal, InvalidOperation
import hashlib
import json
import re
import ssl

import finance
import finance_math
import providers
from providers import MODEL_ID, PublicHTTPSConnection
from store import audit, transaction

BASE_HOST = "api.bf16.ai"
DEFAULT_BASE_URL = "https://api.bf16.ai/v1"
CATALOG_SOURCE = "https://api.bf16.ai/v1/models live catalog"
COMMERCIAL_REFERENCE = "bf16.ai catalog commercial_resale_permitted=true"


class Bf16Error(RuntimeError):
    pass


def _amount(value, name, maximum=Decimal("9999999")):
    if isinstance(value, bool):
        raise ValueError(f"Enter a valid {name}.")
    try:
        number = Decimal(str(value))
        if not number.is_finite() or not 0 <= number <= maximum:
            raise ValueError
        return number.quantize(Decimal("0.00000001"))
    except (InvalidOperation, ValueError) as error:
        raise ValueError(f"Enter a valid {name}.") from error


def _percent(value):
    if isinstance(value, bool):
        raise ValueError("Enter a resale markup percentage between 0 and 10000.")
    try:
        number = Decimal(str(value))
        if not number.is_finite() or not 0 <= number <= 10000:
            raise ValueError
        return number.quantize(Decimal("0.000001"))
    except (InvalidOperation, ValueError) as error:
        raise ValueError("Enter a resale markup percentage between 0 and 10000.") from error


def _base_url(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Enter https://api.bf16.ai/v1 as the bf16.ai base URL.")
    try:
        target = providers.origin(value.strip())
    except ValueError as error:
        raise ValueError("Use https://api.bf16.ai/v1 as the bf16.ai base URL.") from error
    if target.hostname != BASE_HOST or target.path.rstrip("/") != "/v1":
        raise ValueError("Use https://api.bf16.ai/v1 as the bf16.ai base URL.")
    return DEFAULT_BASE_URL


def _slug(model, catalog_slug=None):
    if isinstance(catalog_slug, str) and re.fullmatch(r"[a-z0-9][a-z0-9-]{0,38}", catalog_slug):
        source = catalog_slug
    else:
        source = model.rsplit("/", 1)[-1]
    text = re.sub(r"[^a-z0-9]+", "-", source.lower()).strip("-")
    slug = ("bf16-" + text).rstrip("-")[:40].rstrip("-")
    return slug if re.fullmatch(r"[a-z0-9][a-z0-9-]{1,39}", slug) else "bf16-" + hashlib.sha1(model.encode()).hexdigest()[:12]


def _decrypt(row, cipher):
    return cipher.decrypt(bytes(row["secret_encrypted"])).decode() if row and row["secret_encrypted"] else ""


def _settings_from_row(row, cipher):
    return {
        "base_url": row["base_url"],
        "secret_key": _decrypt(row, cipher),
        "include_cost": bool(row["include_cost"]),
        "require_resale": bool(row["require_resale"]),
        "markup_percent": row["markup_percent"],
    }


def load(db, cipher):
    row = db.execute("SELECT * FROM flashops.bf16_settings WHERE singleton").fetchone()
    if not row:
        return {
            "base_url": DEFAULT_BASE_URL, "secret_key": "", "include_cost": True,
            "require_resale": True, "markup_percent": Decimal(100),
        }
    return _settings_from_row(row, cipher)


def _request(settings, path):
    try:
        target = providers.origin(settings["base_url"])
    except (KeyError, ValueError) as error:
        raise Bf16Error("The bf16.ai base URL is not configured correctly.") from error
    url_path = target.path.rstrip("/") + path
    secret = settings.get("secret_key") or ""
    headers = {"Accept": "application/json", "User-Agent": "FlashAPI-Operations"}
    if secret:
        headers["Authorization"] = "Bearer " + secret
    connection = PublicHTTPSConnection(target.hostname, timeout=30, context=ssl.create_default_context())
    try:
        connection.request("GET", url_path, headers=headers)
        response = connection.getresponse()
        raw = response.read(2_000_000)
        status = response.status
    except (OSError, ValueError) as error:
        raise Bf16Error("bf16.ai could not be reached.") from error
    finally:
        connection.close()
    try:
        body = json.loads(raw)
    except ValueError as error:
        raise Bf16Error("bf16.ai returned an invalid response.") from error
    if status != 200 or not isinstance(body, dict):
        message = None
        if isinstance(body, dict) and isinstance(body.get("error"), dict):
            candidate = body["error"].get("message")
            message = candidate if isinstance(candidate, str) else None
        raise Bf16Error(message or ("bf16.ai rejected the request." if status != 401 else "bf16.ai rejected the API key."))
    return body


def _pricing(item, metadata):
    pricing = metadata.get("pricing_usd_per_1m") if isinstance(metadata.get("pricing_usd_per_1m"), dict) else None
    if pricing is None:
        pricing = item.get("pricing") if isinstance(item.get("pricing"), dict) else {}
        prompt = pricing.get("prompt")
        cached = pricing.get("input_cache_read")
        completion = pricing.get("completion")
        if prompt is None or completion is None:
            return None
        try:
            return {
                "input": str(Decimal(str(prompt)) * Decimal(1_000_000)),
                "cached": str(Decimal(str(cached if cached is not None else prompt)) * Decimal(1_000_000)),
                "output": str(Decimal(str(completion)) * Decimal(1_000_000)),
            }
        except (InvalidOperation, ValueError):
            return None
    if not all(key in pricing for key in ("input", "output")):
        return None
    cached = pricing.get("cached_input", pricing.get("input"))
    return {"input": pricing.get("input"), "cached": cached, "output": pricing.get("output")}


def normalize_catalog(data, require_resale=True):
    entries, skipped = [], []
    seen_slugs = set()
    for item in data if isinstance(data, list) else []:
        if not isinstance(item, dict):
            continue
        model = item.get("id")
        metadata = item.get("bf16") if isinstance(item.get("bf16"), dict) else {}
        if not isinstance(model, str) or not MODEL_ID.fullmatch(model):
            skipped.append({"model": str(model or ""), "reason": "invalid model identifier"})
            continue
        status = metadata.get("status")
        if isinstance(status, str) and status.lower() not in {"", "active"}:
            skipped.append({"model": model, "reason": "model is not active"})
            continue
        resale = metadata.get("commercial_resale_permitted") is True
        if require_resale and not resale:
            skipped.append({"model": model, "reason": "commercial resale is not permitted"})
            continue
        pricing = _pricing(item, metadata)
        if not pricing:
            skipped.append({"model": model, "reason": "no fixed per-token pricing"})
            continue
        try:
            peak = {
                "input": str(_amount(pricing["input"], "input price")),
                "cached": str(_amount(pricing["cached"], "cached input price")),
                "output": str(_amount(pricing["output"], "output price")),
            }
        except ValueError:
            skipped.append({"model": model, "reason": "invalid pricing"})
            continue
        if Decimal(peak["input"]) <= 0 or Decimal(peak["output"]) <= 0:
            skipped.append({"model": model, "reason": "zero per-token pricing"})
            continue
        slug = _slug(model, metadata.get("slug"))
        if slug in seen_slugs:
            slug = (slug[:33] + "-" + hashlib.sha1(model.encode()).hexdigest()[:6])[:40]
        seen_slugs.add(slug)
        name = metadata.get("display_name") or item.get("owned_by") or model
        name = " ".join(str(name).split())[:80]
        if not name.lower().startswith("bf16.ai "):
            name = ("bf16.ai " + name)[:80]
        entries.append({
            "slug": slug, "model": model, "upstream_model": model, "display_name": name,
            "resale": resale, "peak": peak,
        })
    return entries, skipped


def _fetch_catalog(settings, require_resale):
    body = _request(settings, "/models")
    if not isinstance(body.get("data"), list):
        raise Bf16Error("bf16.ai did not return a model catalog.")
    return normalize_catalog(body["data"], require_resale=require_resale)


def _summary(db, row, cipher=None):
    routes = db.execute(
        """SELECT slug,model,display_name,base_url,secret IS NOT NULL AS has_key,
                  commercial_reference,pricing_applied,last_result
           FROM flashops.provider
           WHERE left(slug,5)='bf16-' OR strpos(coalesce(base_url,''),'https://api.bf16.ai')=1
           ORDER BY slug"""
    ).fetchall()
    def stamp(value):
        return value.isoformat() if value is not None else None
    return {
        "base_url": row["base_url"],
        "has_key": bool(row["secret_encrypted"]),
        "api_key": _decrypt(row, cipher) if cipher else "",
        "include_cost": bool(row["include_cost"]),
        "require_resale": bool(row["require_resale"]),
        "markup_percent": format(row["markup_percent"], "f"),
        "balance": {
            "available_usd": format(row["balance_available_usd"], "f") if row["balance_available_usd"] is not None else None,
            "reserved_usd": format(row["balance_reserved_usd"], "f") if row["balance_reserved_usd"] is not None else None,
            "tier": row["tier_name"],
            "concurrency_limit": row["concurrency_limit"],
            "concurrency_in_use": row["concurrency_in_use"],
            "checked_at": stamp(row["balance_checked_at"]),
            "result": row["balance_result"],
        },
        "last_sync_at": stamp(row["last_sync_at"]),
        "last_sync_note": row["last_sync_note"],
        "routes": routes,
    }


def public_summary(db, cipher=None):
    row = db.execute("SELECT * FROM flashops.bf16_settings WHERE singleton").fetchone()
    return _summary(db, row, cipher)


def save_account(actor, data, cipher):
    if not isinstance(data, dict):
        raise ValueError("Enter the bf16.ai account settings.")
    with transaction() as db:
        row = db.execute("SELECT * FROM flashops.bf16_settings WHERE singleton FOR UPDATE").fetchone()
        existing = _decrypt(row, cipher)
        base_url = _base_url(data.get("base_url", row["base_url"] if row else DEFAULT_BASE_URL))
        include_cost = data.get("include_cost")
        require_resale = data.get("require_resale")
        if type(include_cost) is not bool or type(require_resale) is not bool:
            raise ValueError("Choose the cost header and commercial resale settings.")
        markup = _percent(data.get("markup_percent", row["markup_percent"] if row else 100))
        raw_key = data.get("api_key")
        if raw_key is None:
            raw_key = ""
        if not isinstance(raw_key, str):
            raise ValueError("Enter a valid bf16.ai API key.")
        raw_key = raw_key.strip()
        if raw_key and (not 20 <= len(raw_key) <= 2048 or re.search(r"[\r\n\s]", raw_key)):
            raise ValueError("Enter a valid bf16.ai API key.")
        secret = raw_key or existing
        key_changed = bool(raw_key and raw_key != existing)
        if key_changed:
            try:
                _fetch_catalog({"base_url": base_url, "secret_key": raw_key}, require_resale)
            except Bf16Error as error:
                raise ValueError(f"bf16.ai rejected the API key: {error}") from error
        encrypted = cipher.encrypt(secret.encode()) if secret else None
        db.execute(
            """UPDATE flashops.bf16_settings SET base_url=%s, secret_encrypted=%s,
               include_cost=%s, require_resale=%s, markup_percent=%s, changed_at=now(), changed_by=%s
               WHERE singleton""",
            (base_url, encrypted, include_cost, require_resale, markup, actor),
        )
        if key_changed:
            db.execute(
                """UPDATE flashops.bf16_settings SET balance_available_usd=NULL, balance_reserved_usd=NULL,
                   tier_name=NULL, concurrency_limit=NULL, concurrency_in_use=NULL,
                   balance_checked_at=NULL, balance_result=NULL WHERE singleton"""
            )
        if encrypted is not None:
            db.execute(
                """UPDATE flashops.provider SET base_url=%s, secret=%s
                   WHERE left(slug,5)='bf16-' OR strpos(coalesce(base_url,''),'https://api.bf16.ai')=1""",
                (base_url, encrypted),
            )
        else:
            db.execute(
                """UPDATE flashops.provider SET base_url=%s
                   WHERE left(slug,5)='bf16-' OR strpos(coalesce(base_url,''),'https://api.bf16.ai')=1""",
                (base_url,),
            )
        audit(db, "provider.bf16_account_saved", actor, base_url)
    try:
        check_balance(cipher)
    except Bf16Error:
        pass
    with transaction() as db:
        row = db.execute("SELECT * FROM flashops.bf16_settings WHERE singleton").fetchone()
        return _summary(db, row, cipher)


def sync_models(actor, cipher):
    with transaction() as db:
        row = db.execute("SELECT * FROM flashops.bf16_settings WHERE singleton FOR UPDATE").fetchone()
        settings = _settings_from_row(row, cipher)
    entries, skipped = _fetch_catalog(settings, settings["require_resale"])
    created = updated = unchanged = price_changes = 0
    encrypted = cipher.encrypt(settings["secret_key"].encode()) if settings["secret_key"] else None
    for entry in entries:
        peak = finance_math.rates(entry["peak"])
        retail = finance_math.build_retail(peak, peak, "markup", markup=format(settings["markup_percent"], "f"))
        retail_strings = finance_math.rate_json(retail)
        commercial = COMMERCIAL_REFERENCE if entry["resale"] else None
        with transaction() as db:
            existing = db.execute(
                "SELECT * FROM flashops.provider WHERE slug=%s OR model=%s ORDER BY (slug=%s) DESC LIMIT 1",
                (entry["slug"], entry["model"], entry["slug"]),
            ).fetchone()
            if existing and existing["slug"] != entry["slug"]:
                skipped.append({"model": entry["model"], "reason": "public model ID is assigned to another route"})
                continue
            if not existing:
                db.execute(
                    """INSERT INTO flashops.provider
                       (slug,kind,display_name,base_url,secret,model,upstream_model,
                        wholesale_input,wholesale_cached,wholesale_output,
                        retail_input,retail_cached,retail_output,commercial_reference)
                       VALUES (%s,'openai',%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                    (entry["slug"], entry["display_name"], settings["base_url"], encrypted,
                     entry["model"], entry["upstream_model"],
                     entry["peak"]["input"], entry["peak"]["cached"], entry["peak"]["output"],
                     retail_strings["input"], retail_strings["cached"], retail_strings["output"], commercial),
                )
                created += 1
            else:
                db.execute(
                    """UPDATE flashops.provider SET display_name=%s,base_url=%s,
                       secret=COALESCE(%s,secret),upstream_model=%s,commercial_reference=%s,
                       updated_at=now() WHERE slug=%s""",
                    (entry["display_name"], settings["base_url"], encrypted, entry["upstream_model"],
                     commercial, entry["slug"]),
                )
                updated += 1
            revision = finance.current_revision(db, entry["slug"])
        changed = revision is None
        if revision is not None:
            changed = (finance_math.rates(revision["peak"]) != peak
                       or finance_math.rates(revision["offpeak"]) != peak
                       or finance_math.rates(revision["retail"]) != retail)
        if changed:
            finance.save_rate(actor, {
                "slug": entry["slug"], "schedule": "flat", "policy": "markup",
                "markup": format(settings["markup_percent"], "f"),
                "peak": entry["peak"], "offpeak": entry["peak"],
                "source": CATALOG_SOURCE,
            })
            price_changes += 1
        elif existing is not None:
            unchanged += 1
    note = f"{len(entries)} models processed: {created} created, {price_changes} price revisions, {len(skipped)} skipped."
    with transaction() as db:
        db.execute(
            """UPDATE flashops.bf16_settings SET last_sync_at=now(), last_sync_note=%s,
               changed_at=now(), changed_by=%s WHERE singleton""",
            (note[:240], actor),
        )
        audit(db, "provider.bf16_catalog_synced", actor, str(len(entries)), note[:240])
        row = db.execute("SELECT * FROM flashops.bf16_settings WHERE singleton").fetchone()
        summary = _summary(db, row, cipher)
    summary.update(synced=len(entries), created=created, updated=updated, unchanged=unchanged,
                   price_changes=price_changes, skipped=skipped[:50])
    return summary


def _me_numbers(body):
    balance = body.get("balance") if isinstance(body.get("balance"), dict) else {}
    available = _amount(balance.get("available_usd"), "available balance", maximum=Decimal("999999999"))
    reserved = _amount(balance.get("reserved_usd", 0), "reserved balance", maximum=Decimal("999999999"))
    tier = body.get("tier") if isinstance(body.get("tier"), dict) else {}
    tier_name = tier.get("name") or tier.get("id")
    tier_name = str(tier_name) if tier_name is not None else None
    concurrency = body.get("concurrency") if isinstance(body.get("concurrency"), dict) else {}
    limit = concurrency.get("limit")
    in_use = concurrency.get("in_use")
    if limit is not None and (type(limit) is not int or limit < 0):
        raise ValueError("bf16.ai returned an invalid concurrency limit.")
    if in_use is not None and (type(in_use) is not int or in_use < 0):
        raise ValueError("bf16.ai returned an invalid concurrency count.")
    return available, reserved, tier_name, limit, in_use


def _record_balance(body):
    available, reserved, tier_name, limit, in_use = _me_numbers(body)
    with transaction() as db:
        db.execute(
            """UPDATE flashops.bf16_settings SET balance_available_usd=%s,balance_reserved_usd=%s,
               tier_name=%s,concurrency_limit=%s,concurrency_in_use=%s,balance_checked_at=now(),
               balance_result='ok' WHERE singleton""",
            (available, reserved, tier_name, limit, in_use),
        )
        rows = db.execute(
            """SELECT slug FROM flashops.provider
               WHERE left(slug,5)='bf16-' OR strpos(coalesce(base_url,''),'https://api.bf16.ai')=1"""
        ).fetchall()
        for row in rows:
            db.execute(
                """INSERT INTO flashops.upstream_balance
                   (provider_slug,currency,total_balance,topped_up_balance,available,check_result,
                    reserved_usd,tier_name,concurrency_limit,concurrency_in_use)
                   VALUES (%s,'USD',%s,%s,%s,'ok',%s,%s,%s,%s)
                   ON CONFLICT (provider_slug) DO UPDATE SET checked_at=now(),currency='USD',
                   total_balance=EXCLUDED.total_balance,topped_up_balance=EXCLUDED.topped_up_balance,
                   available=EXCLUDED.available,check_result='ok',reserved_usd=EXCLUDED.reserved_usd,
                   tier_name=EXCLUDED.tier_name,concurrency_limit=EXCLUDED.concurrency_limit,
                   concurrency_in_use=EXCLUDED.concurrency_in_use""",
                (row["slug"], available, available, available > 0, reserved, tier_name, limit, in_use),
            )
        row = db.execute("SELECT * FROM flashops.bf16_settings WHERE singleton").fetchone()
        return _summary(db, row)["balance"]


def _mark_balance_unavailable():
    with transaction() as db:
        db.execute(
            """UPDATE flashops.bf16_settings SET balance_available_usd=NULL,balance_reserved_usd=NULL,
               tier_name=NULL,concurrency_limit=NULL,concurrency_in_use=NULL,
               balance_checked_at=now(),balance_result='unavailable' WHERE singleton"""
        )
        db.execute(
            """UPDATE flashops.upstream_balance SET checked_at=now(),check_result='unavailable',
               total_balance=NULL,topped_up_balance=NULL,available=false WHERE provider_slug IN (
                   SELECT slug FROM flashops.provider
                   WHERE left(slug,5)='bf16-' OR strpos(coalesce(base_url,''),'https://api.bf16.ai')=1
               )"""
        )


def check_balance(cipher):
    with transaction() as db:
        row = db.execute("SELECT * FROM flashops.bf16_settings WHERE singleton").fetchone()
        settings = _settings_from_row(row, cipher)
    if not settings["secret_key"]:
        raise ValueError("Save the bf16.ai API key before checking the account balance.")
    try:
        body = _request(settings, "/me")
        return _record_balance(body)
    except (Bf16Error, ValueError) as error:
        _mark_balance_unavailable()
        raise Bf16Error(str(error)) from error


def refresh_balance(cipher):
    with transaction() as db:
        row = db.execute("SELECT * FROM flashops.bf16_settings WHERE singleton").fetchone()
        if not row or not row["secret_encrypted"]:
            return
        settings = _settings_from_row(row, cipher)
    try:
        _record_balance(_request(settings, "/me"))
    except (Bf16Error, ValueError):
        _mark_balance_unavailable()
        print("bf16.ai balance lookup unavailable.")
