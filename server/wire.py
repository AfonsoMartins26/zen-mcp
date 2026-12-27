"""JSON as JavaScript reads and writes it, since both ends of this program's pipes are JavaScript."""
import json
import math
import re

# Half an emoji, which a page can well contain: only an escape can carry it.
LONE = re.compile("[\ud800-\udfff]")


def _constant(name):
    raise ValueError(f"{name} is not JSON")


def _float(text):
    value = float(text)
    return value if math.isfinite(value) else None


def decode(data):
    """Raises ValueError for anything that is not strict JSON."""
    try:
        return json.loads(data, parse_constant=_constant, parse_float=_float)
    except RecursionError:
        raise ValueError("nested too deeply") from None


def text(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def encode(obj):
    try:
        return text(obj).encode("utf-8")
    except UnicodeEncodeError:
        return LONE.sub(lambda half: f"\\u{ord(half[0]):04x}", text(obj)).encode("utf-8")
