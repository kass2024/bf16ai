"""Fixed-point prices, rating and report dates."""
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal, InvalidOperation, ROUND_UP
from zoneinfo import ZoneInfo

ONE_MILLION = Decimal(1_000_000)
QUOTA_PER_USD = Decimal(500_000)
PRICE_SCALE = Decimal("0.00000001")
TOKEN_FIELDS = ("input", "cached", "output")
NAIROBI = ZoneInfo("Africa/Nairobi")
SHANGHAI = ZoneInfo("Asia/Shanghai")


def decimal_value(value, minimum=Decimal(0), maximum=Decimal("9999999"), scale=PRICE_SCALE):
    try:
        if isinstance(value, (bool, float)):
            raise ValueError
        number = Decimal(str(value))
        if not number.is_finite() or not minimum <= number <= maximum or number != number.quantize(scale):
            raise ValueError
        return number
    except (InvalidOperation, TypeError, ValueError) as error:
        raise ValueError(f"Enter a decimal between {minimum} and {maximum} with supported precision.") from error


def rates(values):
    if not isinstance(values, dict):
        raise ValueError("Enter input, cached input and output rates.")
    return {field: decimal_value(values.get(field)) for field in TOKEN_FIELDS}


def rate_json(values):
    return {field: format(values[field], "f") for field in TOKEN_FIELDS}


def build_retail(peak, offpeak, policy, fixed=None, markup=None):
    ceiling = {field: max(peak[field], offpeak[field]) for field in TOKEN_FIELDS}
    if policy == "fixed":
        retail = rates(fixed)
    elif policy == "markup":
        percent = decimal_value(markup, maximum=Decimal(10000), scale=Decimal("0.000001"))
        factor = Decimal(1) + percent / Decimal(100)
        retail = {field: (ceiling[field] * factor).quantize(PRICE_SCALE, rounding=ROUND_UP) for field in TOKEN_FIELDS}
    else:
        raise ValueError("Choose fixed or percentage markup.")
    if any(retail[field] < ceiling[field] or retail[field] > Decimal("9999999") for field in TOKEN_FIELDS):
        raise ValueError("Retail prices must cover the highest configured wholesale rate for each token type.")
    if retail["input"] < Decimal("0.000001") or retail["output"] < Decimal("0.000001"):
        raise ValueError("Set a positive retail price for uncached input and output.")
    return retail


def rate_window(moment, holiday, calendar_known):
    utc = moment.astimezone(timezone.utc)
    if utc.weekday() >= 5 or not (1 <= utc.hour < 4 or 6 <= utc.hour < 10) or holiday:
        return "offpeak"
    return "peak" if calendar_known else "peak-calendar-pending"


def usage_tokens(data, cache_matters):
    if not isinstance(data, dict):
        return None
    prompt, output = data.get("prompt_tokens"), data.get("completion_tokens")
    detail = data.get("prompt_tokens_details")
    cached = detail.get("cached_tokens") if isinstance(detail, dict) else None
    provider_cached = data.get("prompt_cache_hit_tokens")
    if cached is not None and provider_cached is not None and cached != provider_cached:
        return None
    cached = provider_cached if cached is None else cached
    if cached is None and not cache_matters:
        cached = 0
    if any(type(v) is not int or not 0 <= v < 100_000_000 for v in (prompt, cached, output)):
        return None
    miss = data.get("prompt_cache_miss_tokens")
    if cached > prompt or (miss is not None and (type(miss) is not int or miss != prompt - cached)):
        return None
    return prompt, cached, output


def token_cost(values, counts):
    prompt, cached, output = counts
    return ((prompt - cached) * values["input"] + cached * values["cached"] + output * values["output"]) / ONE_MILLION


def bounds(grain, date_text=None):
    day = date.fromisoformat(date_text) if date_text else datetime.now(NAIROBI).date()
    if grain == "daily":
        start, end = day, day + timedelta(days=1)
    elif grain == "weekly":
        start = day - timedelta(days=day.weekday())
        end = start + timedelta(days=7)
    elif grain == "monthly":
        start = day.replace(day=1)
        end = (start + timedelta(days=32)).replace(day=1)
    else:
        raise ValueError("Choose daily, weekly or monthly.")
    return datetime.combine(start, time.min, NAIROBI), datetime.combine(end, time.min, NAIROBI)


def unit_margin(retail, cost):
    return ((retail - cost) * 100 / retail).quantize(Decimal("0.0001")) if retail else None
