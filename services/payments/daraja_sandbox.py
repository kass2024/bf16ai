#!/usr/bin/env python3
"""Exercise Safaricom's sandbox only. No gateway quota changes."""
import argparse
import base64
import json
import os
import re
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone


BASE = "https://sandbox.safaricom.co.ke"


class RefuseRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, descriptor, code, message, headers, target):
        return None


HTTP = urllib.request.build_opener(RefuseRedirects())


def request(path, authorization, payload=None):
    data = None if payload is None else json.dumps(payload).encode()
    headers = {"Authorization": authorization, "Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    with HTTP.open(urllib.request.Request(BASE + path, data=data, headers=headers), timeout=15) as response:
        return json.load(response)


def merchant_payload():
    shortcode = os.environ["DARAJA_SANDBOX_SHORTCODE"]
    if not re.fullmatch(r"[0-9]{5,7}", shortcode):
        raise ValueError("Invalid sandbox shortcode.")
    timestamp = datetime.now(timezone(timedelta(hours=3))).strftime("%Y%m%d%H%M%S")
    passkey = os.environ["DARAJA_SANDBOX_PASSKEY"]
    password = base64.b64encode(f"{shortcode}{passkey}{timestamp}".encode()).decode()
    return {"BusinessShortCode": shortcode, "Password": password, "Timestamp": timestamp}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="mode", required=True)
    initiate = sub.add_parser("initiate")
    initiate.add_argument("sandbox_mobile", help="Safaricom's sandbox test mobile in 254 format")
    initiate.add_argument("amount_kes", type=int)
    initiate.add_argument("reference")
    initiate.add_argument("callback_url")
    report = sub.add_parser("query")
    report.add_argument("checkout_request_id")
    args = parser.parse_args()
    body = merchant_payload()

    if args.mode == "initiate":
        if not re.fullmatch(r"254[17][0-9]{8}", args.sandbox_mobile):
            parser.error("Use a Safaricom sandbox mobile number in 254 format.")
        if not 1 <= args.amount_kes <= 1000:
            parser.error("Sandbox amount must be between KES 1 and 1,000.")
        if not re.fullmatch(r"[A-Za-z0-9]{1,12}", args.reference):
            parser.error("Use an alphanumeric reference of at most 12 characters.")
        callback = urllib.parse.urlsplit(args.callback_url)
        if callback.scheme != "https" or not callback.hostname or callback.username or callback.fragment:
            parser.error("Provide an HTTPS sandbox callback endpoint that you control.")
        body.update(
            TransactionType="CustomerPayBillOnline", Amount=args.amount_kes,
            PartyA=args.sandbox_mobile, PartyB=body["BusinessShortCode"],
            PhoneNumber=args.sandbox_mobile, CallBackURL=args.callback_url,
            AccountReference=args.reference, TransactionDesc="FlashAPI test",
        )
        route = "/mpesa/stkpush/v1/processrequest"
    else:
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", args.checkout_request_id):
            parser.error("Invalid CheckoutRequestID.")
        body["CheckoutRequestID"] = args.checkout_request_id
        route = "/mpesa/stkpushquery/v1/query"

    client_auth = os.environ["DARAJA_SANDBOX_CONSUMER_KEY"] + ":" + os.environ["DARAJA_SANDBOX_CONSUMER_SECRET"]
    basic = "Basic " + base64.b64encode(client_auth.encode()).decode()
    token = request("/oauth/v1/generate?grant_type=client_credentials", basic)["access_token"]
    result = request(route, "Bearer " + token, body)
    allowed = ("MerchantRequestID", "CheckoutRequestID", "ResponseCode", "ResultCode")
    print(json.dumps({key: result[key] for key in allowed if key in result}, indent=2))


if __name__ == "__main__":
    main()
