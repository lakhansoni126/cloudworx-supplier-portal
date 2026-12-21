"""Column labels and aliases (data only, CONTRACTS 4.4). Extend freely; matching code reads this table."""
import re
import unicodedata

LABELS: dict[str, tuple[str, list[str]]] = {
    "partNumber": ("part number", ["part no", "part #", "pn", "item number", "article number", "drawing number", "品番", "部品番号"]),
    "partName": ("part name", ["description", "item", "designation", "品名"]),
    "material": ("material", ["raw material", "raw material cost", "material cost", "rm cost", "材料費"]),
    "process": ("process", ["process cost", "conversion", "conversion cost", "machining", "manufacturing cost", "加工費"]),
    "overhead": ("overhead", ["overheads", "oh", "sga", "factory overhead", "間接費"]),
    "tooling": ("tooling", ["tooling cost", "tool amortisation", "tool amortization", "amortisation", "型費"]),
    "logistics": ("logistics", ["freight", "packaging", "freight packing", "logistics packaging", "transport", "物流費"]),
    "margin": ("margin", ["profit", "profit margin", "mark up", "markup", "利益"]),
    "totalUnitPrice": ("total unit price", ["unit price", "total price", "piece price", "price per unit", "total", "単価"]),
    "currency": ("currency", ["curr", "ccy", "währung", "通貨"]),
}


def normalise(s: object) -> str:
    """lowercase, NFKC, drop bracketed text, currency symbols/codes and punctuation, collapse spaces."""
    s = unicodedata.normalize("NFKC", str(s)).lower()
    s = re.sub(r"[(\[].*?[)\]]", " ", s)
    s = s.replace("#", " no ")
    s = re.sub(r"[€$₹¥£]|\b(?:eur|usd|inr|jpy|gbp)\b", " ", s)
    s = re.sub(r"[\W_]+", " ", s)
    return " ".join(s.split())


# field -> (canonical, set of aliases, all labels), all normalised
NORMALISED = {
    f: (normalise(label), {normalise(a) for a in aliases}, [normalise(label), *map(normalise, aliases)])
    for f, (label, aliases) in LABELS.items()
}


def lookup(header: str) -> tuple[str, str] | None:
    """Exact/alias lookup of a header: (field, 'exact'|'alias') or None."""
    h = normalise(header)
    for field, (label, aliases, _) in NORMALISED.items():
        if h == label:
            return field, "exact"
        if h in aliases:
            return field, "alias"
    return None
