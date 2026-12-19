"""Management operations on the pinned New API release."""
import json
import os
import urllib.error
import urllib.request

GATEWAY = os.environ.get("OPS_GATEWAY", "http://gateway:3000")


class GatewayError(RuntimeError):
    pass


def api(path, *, identity=None, body=None, method=None):
    headers = {"Accept": "application/json", "User-Agent": "FlashAPI-Operations"}
    if identity:
        headers.update(Authorization="Bearer " + identity[0])
        headers["New-Api-User"] = str(identity[1])
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode()
    request = urllib.request.Request(GATEWAY + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=12) as response:
            message = json.load(response)
    except (OSError, ValueError) as error:
        raise GatewayError("Gateway did not accept the request.") from error
    if not message.get("success"):
        raise GatewayError("Gateway rejected the operation. Check account permissions and configuration.")
    return message.get("data")


def update_option(identity, name, value):
    api("/api/option/", identity=identity, method="PUT", body={"key": name, "value": value})


def apply_price(identity, model, input_price, cache_price, output_price):
    options = {option["key"]: option["value"] for option in api("/api/option/", identity=identity)}
    values = {
        "ModelRatio": input_price / 2,
        "CacheRatio": cache_price / input_price,
        "CompletionRatio": output_price / input_price,
    }
    groups = json.loads(options.get("GroupRatio") or "{}")
    if groups.get("default", 1) != 1:
        raise GatewayError("The default gateway pricing group must use a factor of 1.")
    fixed = json.loads(options.get("ModelPrice") or "{}")
    if model in fixed:
        raise GatewayError("Remove the model's fixed per-request price before applying token pricing.")
    for key, value in values.items():
        current = json.loads(options.get(key) or "{}")
        current[model] = float(value)
        update_option(identity, key, json.dumps(current, separators=(",", ":")))
    modes = json.loads(options.get("billing_setting.billing_mode") or "{}")
    modes[model] = "ratio"
    update_option(identity, "billing_setting.billing_mode", json.dumps(modes, separators=(",", ":")))
