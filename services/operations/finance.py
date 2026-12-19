"""Immutable provider rate snapshots, accounting entries and reports."""
from collections import defaultdict
from contextlib import nullcontext
import csv
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from io import StringIO
import json
import re
from uuid import uuid4

from flask import abort
from psycopg.types.json import Jsonb

from finance_math import (
    NAIROBI, QUOTA_PER_USD, SHANGHAI, TOKEN_FIELDS, bounds, build_retail,
    decimal_value, rate_json, rate_window, rates, token_cost, unit_margin, usage_tokens,
)
from store import audit, transaction


def current_revision(db, slug):
    return db.execute(
        "SELECT * FROM flashops.price_revision WHERE provider_slug=%s ORDER BY id DESC LIMIT 1", (slug,)
    ).fetchone()


def wallet_rate(db, moment=None):
    return db.execute(
        """SELECT id,kes_per_usd FROM flashops.finance_fx WHERE effective_at<=%s
           ORDER BY effective_at DESC LIMIT 1""",
        (moment or datetime.now(timezone.utc),),
    ).fetchone()


def save_rate(actor, data):
    slug = data.get("slug")
    schedule = data.get("schedule")
    if schedule not in {"flat", "deepseek"}:
        raise ValueError("Choose a flat or DeepSeek time-of-day schedule.")
    source = evidence(data.get("source"), 240)
    peak = rates(data.get("peak"))
    offpeak = rates(data.get("offpeak")) if schedule == "deepseek" else peak
    policy = data.get("policy")
    markup = data.get("markup")
    retail = build_retail(peak, offpeak, policy, data.get("retail"), markup)
    markup = decimal_value(markup, maximum=Decimal(10000), scale=Decimal("0.000001")) if policy == "markup" else None
    with transaction() as db:
        provider = db.execute(
            "SELECT kind FROM flashops.provider WHERE slug=%s FOR UPDATE", (slug,)
        ).fetchone()
        if not provider:
            abort(404, "Save the provider before configuring a rate.")
        if provider["kind"] == "fixture" and any(peak[field] or offpeak[field] for field in TOKEN_FIELDS):
            abort(409, "A local fixture cannot record an upstream expense.")
        row = db.execute(
            """INSERT INTO flashops.price_revision (provider_slug,schedule,retail_policy,markup_percent,peak,offpeak,retail,source,changed_by)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
            (slug, schedule, policy, markup, Jsonb(rate_json(peak)), Jsonb(rate_json(offpeak)), Jsonb(rate_json(retail)), source, actor),
        ).fetchone()
        db.execute(
            """UPDATE flashops.provider SET wholesale_input=%s,wholesale_cached=%s,wholesale_output=%s,
               retail_input=%s,retail_cached=%s,retail_output=%s,pricing_applied=false WHERE slug=%s""",
            tuple(peak[field] for field in TOKEN_FIELDS) + tuple(retail[field] for field in TOKEN_FIELDS) + (slug,),
        )
        audit(db, "finance.rate_saved", actor, slug, str(row["id"]))
    return row


def assert_native_price(db, provider, retail):
    options = {row["key"]: row["value"] for row in db.execute(
        "SELECT key,value FROM flashops.native_rate_settings"
    ).fetchall()}
    model = provider["model"]

    def mapping(name):
        return json.loads(options.get(name) or "{}", parse_float=Decimal, parse_int=Decimal)

    try:
        model_ratio = mapping("ModelRatio")[model]
        input_price = 2 * model_ratio
        native = {
            "input": input_price,
            "cached": input_price * mapping("CacheRatio")[model],
            "output": input_price * mapping("CompletionRatio")[model],
        }
        special_groups = mapping("GroupGroupRatio")
        quota_per_usd = Decimal(options.get("QuotaPerUnit") or "500000")
        verified = (
            model not in mapping("ModelPrice")
            and mapping("billing_setting.billing_mode").get(model) == "ratio"
            and mapping("GroupRatio").get("default", 1) == 1
            and not any(isinstance(rule,dict) and rule.get("default",1) != 1 for rule in special_groups.values())
            and quota_per_usd == 500000
            and all(abs(native[key]-retail[key]) <= Decimal("0.000000000001") for key in retail)
        )
    except (KeyError, TypeError, ValueError, ArithmeticError):
        verified = False
    if not verified:
        abort(409, "The model is paused because its gateway prices do not match the saved retail rates.")


def begin_request(db, provider, mode):
    moment = datetime.now(timezone.utc)
    revision = current_revision(db, provider["slug"])
    retail = {field: provider[f"retail_{field}"] for field in TOKEN_FIELDS}
    peak = {field: provider[f"wholesale_{field}"] for field in TOKEN_FIELDS}
    window = "flat"
    wholesale = peak
    if revision:
        peak, offpeak = rates(revision["peak"]), rates(revision["offpeak"])
        if retail != rates(revision["retail"]):
            abort(409, "Provider pricing needs to be reapplied.")
        if revision["schedule"] == "deepseek":
            china_day = moment.astimezone(SHANGHAI).date()
            calendar = db.execute(
                """SELECT EXISTS (SELECT 1 FROM flashops.billing_calendar WHERE holiday=%s) AS holiday,
                   EXISTS (SELECT 1 FROM flashops.billing_calendar_year WHERE year=%s) AS known""",
                (china_day, china_day.year),
            ).fetchone()
            window = rate_window(moment, calendar["holiday"], calendar["known"])
        wholesale = offpeak if window == "offpeak" else peak
        ceiling = {field: max(peak[field], offpeak[field]) for field in TOKEN_FIELDS}
    else:
        ceiling = peak
    if provider["kind"] == "openai" and any(retail[field] < ceiling[field] for field in TOKEN_FIELDS):
        abort(409, "The model is paused because its retail rate is below wholesale.")
    if provider["kind"] == "openai" and provider["native_channel_id"] is not None:
        assert_native_price(db, provider, retail)
    correlation = uuid4().hex
    db.execute(
        """INSERT INTO flashops.request_finance
           (correlation,provider_slug,price_revision_id,channel_id,mode,kind,model,pricing_period,wholesale_rates,retail_rates,started_at)
           VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
        (correlation, provider["slug"], revision["id"] if revision else None, provider["native_channel_id"],
         mode, provider["kind"], provider["model"], window, Jsonb(rate_json(wholesale)), Jsonb(rate_json(retail)), moment),
    )
    return correlation, wholesale, retail


def finish_request(attempt, usage, upstream_id=None, failed=False):
    correlation, wholesale, retail = attempt
    counts = usage_tokens(usage, wholesale["cached"] != wholesale["input"] or retail["cached"] != retail["input"])
    if not isinstance(upstream_id, str) or not re.fullmatch(r"[a-zA-Z0-9_.:/-]{1,128}", upstream_id):
        upstream_id = None
    outcome = "measured" if counts is not None else "upstream-error" if failed else "usage-missing"
    totals = counts or (None, None, None)
    with transaction() as db:
        db.execute(
            """UPDATE flashops.request_finance SET completed_at=now(), outcome=%s,provider_request_id=%s,
               input_tokens=%s,cached_tokens=%s,output_tokens=%s,rated_cost_usd=%s,retail_list_usd=%s
               WHERE correlation=%s AND outcome='pending'""",
            (outcome, upstream_id, *totals, token_cost(wholesale, counts) if counts is not None else None,
             token_cost(retail, counts) if counts is not None else None, correlation),
        )


def evidence(raw, maximum=160):
    if not isinstance(raw, str) or not 4 <= len(raw.strip()) <= maximum:
        raise ValueError("Enter an evidence or billing source reference.")
    return raw.strip()


def fx_update(actor, data):
    amount = decimal_value(data.get("kes_per_usd"), Decimal("0.0001"), Decimal(10000), Decimal("0.0001"))
    source = evidence(data.get("source"))
    effective = datetime.now(timezone.utc)
    if data.get('date'):
        effective = datetime.combine(date_arg(data['date']), time.min, NAIROBI)
    if effective > datetime.now(timezone.utc):
        raise ValueError('Record an exchange rate for today or an earlier date.')
    with transaction() as db:
        row = db.execute(
            "INSERT INTO flashops.finance_fx (kes_per_usd,effective_at,source,changed_by) VALUES(%s,%s,%s,%s) RETURNING id",
            (amount, effective, source, actor),
        ).fetchone()
        audit(db, "finance.fx_saved", actor, str(row["id"]), source)
    return row


def configure(actor, data):
    margin = decimal_value(data.get("min_margin"), maximum=Decimal(100), scale=Decimal("0.0001"))
    balance = decimal_value(data.get("low_balance_usd"))
    with transaction() as db:
        db.execute("UPDATE flashops.finance_settings SET min_margin=%s,low_balance_usd=%s", (margin, balance))
        audit(db, "finance.alert_thresholds", actor, "settings")


def date_arg(value):
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError) as error:
        raise ValueError("Enter a valid statement date.") from error


def add_entry(actor, mode, data, connection=None):
    kind = data.get("kind")
    currency = data.get("currency")
    if kind not in {"statement","request_cost","payment_fee","hosting","operating"} or currency not in {"USD","KES"}:
        raise ValueError("Choose a valid entry type and currency.")
    when = date_arg(data.get("date"))
    if when > datetime.now(NAIROBI).date():
        raise ValueError("Record expenses or charges on their actual date.")
    amount = decimal_value(data.get("amount"), scale=Decimal("0.01") if currency == "KES" else Decimal("0.00000001"))
    if amount == 0 and kind not in {"statement", "request_cost"}:
        raise ValueError("Enter a positive amount for an expense.")
    reference = evidence(data.get("reference"))
    provider = data.get("slug") if kind == "statement" else None
    correlation = data.get("correlation") if kind == "request_cost" else None
    order_id = data.get("order_id") if kind == "payment_fee" else None
    with (nullcontext(connection) if connection is not None else transaction()) as db:
        rate = wallet_rate(db, datetime.combine(when + date.resolution, time.min, NAIROBI) - timedelta(microseconds=1)) if currency == "KES" else None
        if currency == "KES" and not rate:
            abort(409, "Record an exchange rate in force for this date before importing KES.")
        if provider:
            if not db.execute("SELECT 1 FROM flashops.provider WHERE kind='openai' AND slug=%s", (provider,)).fetchone():
                abort(409, "Choose an external provider route for the statement.")
        if kind == "statement" and not provider:
            raise ValueError("A provider route slug is required.")
        if kind == "request_cost":
            if not isinstance(correlation, str) or not re.fullmatch(r"[a-f0-9]{32}", correlation):
                raise ValueError("Enter the request correlation from the financial report.")
            target = db.execute(
                """SELECT started_at FROM flashops.request_finance WHERE correlation=%s AND mode=%s AND kind='openai'""",
                (correlation, mode),
            ).fetchone()
            if not target or target["started_at"].astimezone(NAIROBI).date() != when:
                abort(409, "Choose an upstream request whose service date matches the statement.")
        if kind == "payment_fee":
            from uuid import UUID
            try:
                order_id = UUID(order_id)
            except (ValueError, TypeError, AttributeError) as error:
                raise ValueError("Enter the verified payment order ID.") from error
            paid = db.execute(
                """SELECT 1 FROM flashops.payment_order WHERE order_id=%s AND mode='commercial'
                   AND state IN ('credited','refunded')""", (order_id,),
            ).fetchone()
            if not paid or mode != "commercial":
                abort(409, "Processing fees must reference a settled real payment.")
        row = db.execute(
            """INSERT INTO flashops.finance_entry
               (mode,kind,effective_day,amount,currency,amount_usd,fx_id,provider_slug,correlation,order_id,reference,recorded_by)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
            (mode, kind, when, amount, currency, amount / rate["kes_per_usd"] if rate else amount,
             rate["id"] if rate else None, provider, correlation, order_id, reference, actor),
        ).fetchone()
        audit(db, "finance.evidence_recorded", actor, str(row["id"]), reference)
    return row


def read_statements(csv_text):
    if not isinstance(csv_text, str) or not csv_text.strip():
        raise ValueError("Provide provider statement CSV rows.")
    rows = csv.DictReader(StringIO(csv_text.lstrip("\ufeff")), strict=True)
    columns = ["date","provider_slug","amount","currency","reference"]
    try:
        if rows.fieldnames != columns:
            raise ValueError("Use CSV columns date,provider_slug,amount,currency,reference.")
        for index,row in enumerate(rows,1):
            if index > 200 or None in row or any(not isinstance(row[name],str) or not row[name].strip() for name in columns):
                raise ValueError("Use one complete statement per row, with at most 200 rows.")
            yield {
                "kind":"statement", "date":row["date"].strip(), "slug":row["provider_slug"].strip(),
                "amount":row["amount"].strip(), "currency":row["currency"].strip(), "reference":row["reference"].strip(),
            }
    except csv.Error as error:
        raise ValueError("The statement CSV has invalid quoting.") from error


def import_statements(actor, mode, data):
    rows = list(read_statements(data.get("csv")))
    if not rows:
        raise ValueError("The statement CSV contains no data rows.")
    with transaction() as db:
        for row in rows:
            add_entry(actor,mode,row,connection=db)
    return {"imported":len(rows)}


def calendar_update(actor, data):
    holiday = date_arg(data.get("date"))
    source = evidence(data.get("source"), 240)
    action = data.get("action")
    with transaction() as db:
        if action == "holiday":
            db.execute("""INSERT INTO flashops.billing_calendar VALUES(%s,%s)
                       ON CONFLICT (holiday) DO UPDATE SET source=excluded.source""", (holiday, source))
        elif action == "ordinary":
            db.execute("DELETE FROM flashops.billing_calendar WHERE holiday=%s", (holiday,))
        elif action == "year":
            db.execute("""INSERT INTO flashops.billing_calendar_year VALUES(%s,%s)
                       ON CONFLICT (year) DO UPDATE SET source=excluded.source""", (holiday.year, source))
        else:
            raise ValueError("Choose holiday, ordinary day, or confirmed calendar year.")
        audit(db, "finance.calendar_" + action, actor, holiday.isoformat(), source)
