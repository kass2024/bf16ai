"""Administrator-only views of cash, usage and reconciliation evidence."""
from decimal import Decimal

from finance_math import QUOTA_PER_USD, bounds, rates, unit_margin
from store import transaction

ZERO = Decimal(0)


def summarize_costs(groups, statements):
    combined = { (row["provider_slug"], row["service_day"]): row for row in groups }
    totals = dict(rated=ZERO, confirmed=ZERO, statement_cost=ZERO, applied_cost=ZERO,
                  unknown_requests=0, uncovered_provider_days=0, statement_days=0, statement_variance=ZERO)
    for key in combined.keys() | statements.keys():
        row = combined.get(key, {})
        rated, confirmed = row.get("rated", ZERO), row.get("confirmed", ZERO)
        totals["rated"] += rated
        totals["confirmed"] += confirmed
        if key in statements:
            totals["statement_cost"] += statements[key]
            totals["statement_variance"] += statements[key] - row.get("resolved", ZERO)
            totals["applied_cost"] += statements[key]
            totals["statement_days"] += 1
        else:
            totals["applied_cost"] += row.get("resolved", ZERO)
            totals["unknown_requests"] += row.get("unknown", 0)
            totals["uncovered_provider_days"] += 1
    totals["final"] = not totals["uncovered_provider_days"]
    return totals


def cash_liability(db):
    """Apply paid quota additions, consumption and documented refunds in time order."""
    return db.execute(
        """WITH modeled AS (
            SELECT DISTINCT ON (user_id) user_id,balance FROM flashops.cash_events
            ORDER BY user_id,occurred DESC,priority DESC,tie DESC
          )
          SELECT coalesce(sum(greatest(u.quota,0)) FILTER (WHERE u.deleted_at IS NULL),0) AS wallet_quota,
                 coalesce(sum(least(greatest(u.quota,0),coalesce(m.balance,0))) FILTER (WHERE u.deleted_at IS NULL),0) AS supported_quota,
                 coalesce(sum(greatest(coalesce(m.balance,0)-CASE WHEN u.deleted_at IS NULL THEN greatest(u.quota,0) ELSE 0 END,0)),0) AS unmatched_quota,
                 count(*) FILTER (WHERE u.deleted_at IS NULL AND u.quota<0) AS negative_wallets
          FROM public.users u LEFT JOIN modeled m ON m.user_id=u.id WHERE u.role=1"""
    ).fetchone()


def absorbed_cost(db, mode, begin, end):
    groups = db.execute(
        """SELECT r.provider_slug,(r.started_at AT TIME ZONE 'UTC')::date AS service_day,
                  coalesce(sum(r.rated_cost_usd),0) AS rated,coalesce(sum(a.amount_usd),0) AS confirmed,
                  coalesce(sum(coalesce(a.amount_usd,r.rated_cost_usd)),0) AS resolved,
                  count(*) FILTER (WHERE a.amount_usd IS NULL AND r.rated_cost_usd IS NULL) AS unknown
           FROM flashops.request_finance r LEFT JOIN flashops.finance_entry a
             ON a.correlation=r.correlation AND a.kind='request_cost' AND a.mode=r.mode
           WHERE r.mode=%s AND r.kind='openai' AND r.started_at>=%s AND r.started_at<%s GROUP BY 1,2""",
        (mode, begin, end),
    ).fetchall()
    evidence = db.execute(
        """SELECT kind,effective_day,provider_slug,amount_usd,reference FROM flashops.finance_entry
           WHERE mode=%s AND effective_day>=%s AND effective_day<%s AND kind<>'request_cost'
           ORDER BY effective_day,id""", (mode, begin.date(), end.date()),
    ).fetchall()
    statements = {(row["provider_slug"], row["effective_day"]): row["amount_usd"]
                  for row in evidence if row["kind"] == "statement"}
    category = dict.fromkeys(("statement","payment_fee","hosting","operating"), ZERO)
    for row in evidence:
        category[row["kind"]] += row["amount_usd"]
    by_day = {(row["provider_slug"],row["service_day"]):row for row in groups}
    reconciliation = []
    for slug,when in sorted(by_day.keys() | statements.keys(), key=lambda key: (key[1],key[0]), reverse=True):
        rated = by_day.get((slug,when),{}).get("resolved", ZERO)
        statement = statements.get((slug,when))
        reconciliation.append({"provider":slug,"date":when.isoformat(),"usage_or_confirmed":rated,
                               "statement":statement,"variance":statement-rated if statement is not None else None})
    return summarize_costs(groups, statements), category,reconciliation[:100]


def commercial_movements(db, begin, end):
    return db.execute(
        """SELECT coalesce(sum(kes_minor / CASE WHEN currency='USD' THEN 1 ELSE NULLIF(rate_kes_per_usd,0) END)
                             FILTER (WHERE credited_at>=%s AND credited_at<%s),0) AS deposits,
                  coalesce(sum(kes_minor / CASE WHEN currency='USD' THEN 1 ELSE NULLIF(rate_kes_per_usd,0) END)
                             FILTER (WHERE refunded_at>=%s AND refunded_at<%s),0) AS refunds
           FROM flashops.payment_order WHERE mode='commercial'""",
        (begin, end, begin, end),
    ).fetchone()


NATIVE_REVENUE = """
    SELECT l.id,l.user_id,l.token_id,l.model_name,l.quota,l.channel_id,l.upstream_request_id,l.request_id,l.created_at,
           coalesce(cash.earned_quota,0) AS earned_quota
    FROM public.logs l LEFT JOIN public.users u ON u.id=l.user_id
    LEFT JOIN flashops.cash_events cash ON cash.log_id=l.id
    WHERE l.type=2 AND (u.role=1 OR cash.log_id IS NOT NULL) AND l.created_at>=%s AND l.created_at<%s
"""


def usage_report(db, mode, begin, end):
    start_ts, end_ts = int(begin.timestamp()), int(end.timestamp())
    query = """
      WITH bill AS (""" + NATIVE_REVENUE + """),
      joined AS (
         SELECT b.id,b.user_id,b.token_id,b.model_name,b.quota,b.earned_quota,r.correlation,r.kind,r.pricing_period,
                r.outcome,r.input_tokens,r.cached_tokens,r.output_tokens,r.provider_request_id,r.rated_cost_usd,
                a.amount_usd AS confirmed_usd,b.created_at,b.request_id
         FROM bill b LEFT JOIN flashops.request_finance r
           ON r.correlation=b.upstream_request_id AND r.channel_id=b.channel_id
         LEFT JOIN flashops.finance_entry a ON a.correlation=r.correlation AND a.kind='request_cost'
         WHERE coalesce(r.mode, CASE WHEN b.earned_quota>0 THEN 'commercial' ELSE 'testing' END)=%s
      )
    """
    args = (start_ts,end_ts,mode)
    total = db.execute(
        query + """SELECT coalesce(sum(quota),0) AS quota,coalesce(sum(earned_quota),0) AS earned_quota,
                   count(*) FILTER (WHERE correlation IS NULL) AS unmatched_bills FROM joined""", args,
    ).fetchone()
    recent = db.execute(
        query + "SELECT * FROM joined ORDER BY created_at DESC,id DESC LIMIT 100", args,
    ).fetchall()
    for row in recent:
        cost = row["confirmed_usd"] if row["confirmed_usd"] is not None else row["rated_cost_usd"]
        revenue = row["earned_quota"] / QUOTA_PER_USD if mode == "commercial" else ZERO
        row.update(revenue_usd=revenue, gross_usd=revenue-cost if cost is not None else None,
                   cost_basis="provider-confirmed" if row["confirmed_usd"] is not None else
                              "usage-rated" if cost is not None else "unmatched")
    dimensions = {}
    for field in ("user_id","token_id","model_name"):
        rows = db.execute(
            query + f"""SELECT {field} AS item,count(*) AS calls,sum(quota) AS quota,sum(earned_quota) AS earned_quota,
               coalesce(sum(coalesce(confirmed_usd,rated_cost_usd)),0) AS assigned_cost,
               count(*) FILTER (WHERE confirmed_usd IS NULL AND rated_cost_usd IS NULL) AS unmatched
               FROM joined GROUP BY {field} ORDER BY sum(quota) DESC,{field} LIMIT 50""", args,
        ).fetchall()
        for row in rows:
            row["earned_usd"] = row["earned_quota"] / QUOTA_PER_USD if mode == "commercial" else ZERO
            row["gross_usd"] = row["earned_usd"]-row["assigned_cost"] if not row["unmatched"] else None
        dimensions[field] = rows
    return total,recent,dimensions


def report(mode, grain, date_text):
    begin,end = bounds(grain,date_text)
    with transaction() as db:
        db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        cost,expenses,reconciliation = absorbed_cost(db,mode,begin,end)
        total,recent,dimensions = usage_report(db,mode,begin,end)
        unmatched_attempts = db.execute(
            """SELECT r.correlation,r.provider_slug,r.model,r.pricing_period,r.outcome,r.rated_cost_usd
               FROM flashops.request_finance r WHERE r.mode=%s AND r.kind='openai'
               AND r.started_at>=%s AND r.started_at<%s AND NOT EXISTS (
                 SELECT 1 FROM public.logs l WHERE l.type=2 AND l.channel_id=r.channel_id
                 AND l.upstream_request_id=r.correlation)
               ORDER BY r.started_at DESC LIMIT 100""", (mode,begin,end)
        ).fetchall()
        deposits = commercial_movements(db,begin,end) if mode == "commercial" else {"deposits":0,"refunds":0}
        balances = cash_liability(db)
        settings = db.execute(
            "SELECT min_margin,low_balance_usd FROM flashops.finance_settings"
        ).fetchone()
        current_rates = db.execute(
            """SELECT p.slug,p.display_name,p.model,p.base_url,p.secret IS NOT NULL AS has_key,p.pricing_applied,
                      r.schedule,r.retail_policy,r.markup_percent,r.peak,r.offpeak,r.retail,r.source,
                      b.checked_at,b.total_balance,b.currency,b.available,b.check_result
               FROM flashops.provider p
               LEFT JOIN LATERAL (SELECT * FROM flashops.price_revision WHERE provider_slug=p.slug ORDER BY id DESC LIMIT 1) r ON true
               LEFT JOIN flashops.upstream_balance b ON b.provider_slug=p.slug ORDER BY p.slug"""
        ).fetchall()
        outstanding = {
            "current_customer_wallet_usd": balances["wallet_quota"] / QUOTA_PER_USD,
            "cash_backed_supported_usd": balances["supported_quota"] / QUOTA_PER_USD,
            "unmatched_cash_usd": balances["unmatched_quota"] / QUOTA_PER_USD,
            "negative_wallets": balances["negative_wallets"],
        }
    earned = total["earned_quota"] / QUOTA_PER_USD if mode == "commercial" else ZERO
    gross = earned-cost["applied_cost"]
    operating = gross-expenses["payment_fee"]-expenses["hosting"]-expenses["operating"]
    alerts = []
    for row in current_rates:
        threshold = settings["low_balance_usd"]
        if row["available"] is False or (threshold is not None and row["currency"] == "USD" and
                row["total_balance"] is not None and row["total_balance"] <= threshold):
            alerts.append({"type":"upstream balance","provider":row["slug"],"detail":"Upstream balance is low or unavailable."})
        if row["check_result"] == "unavailable":
            alerts.append({"type":"balance check","provider":row["slug"],"detail":"The last balance lookup failed."})
        if row["retail"] and settings["min_margin"] is not None:
            retail, peak, offpeak = rates(row["retail"]), rates(row["peak"]), rates(row["offpeak"])
            margins = [unit_margin(retail[field],max(peak[field],offpeak[field])) for field in retail]
            if any(margin is not None and margin < settings["min_margin"] for margin in margins):
                alerts.append({"type":"model margin","provider":row["slug"],"detail":"A retail token rate is below the configured margin target."})
    margin = unit_margin(earned,cost["applied_cost"])
    if margin is not None and settings["min_margin"] is not None and margin < settings["min_margin"]:
        alerts.append({"type":"period margin","provider":None,"detail":"This period is below the configured margin target."})
    complete = not cost["unknown_requests"] and (mode == "testing" or not total["unmatched_bills"])
    return dict(
        mode=mode, start=begin.date().isoformat(), end_exclusive=end.date().isoformat(),
        deposits_usd=deposits["deposits"]/Decimal(100), refunds_usd=deposits["refunds"]/Decimal(100),
        earned_usd=earned, simulated_debits_usd=total["quota"]/QUOTA_PER_USD if mode == "testing" else ZERO,
        costs=cost, unmatched_bills=total["unmatched_bills"], gross_usd=gross if complete else None,
        operating_usd=operating if complete else None,
        payment_fees_usd=expenses["payment_fee"], hosting_usd=expenses["hosting"],
        operating_expenses_usd=expenses["operating"], balances=outstanding, settings=settings,
        alerts=alerts, providers=current_rates, requests=recent, dimensions=dimensions,
        unmatched_attempts=unmatched_attempts, reconciliation=reconciliation,
    )
