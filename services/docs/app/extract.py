"""Cost-breakdown workbook extraction. Algorithm: docs/CONTRACTS.md section 4.3."""
import io
import logging
import os
import re
import threading
import time
import unicodedata
import zipfile
from typing import Literal, NamedTuple

from openpyxl import load_workbook
from openpyxl.utils import get_column_letter
from pydantic import BaseModel
from rapidfuzz import fuzz

from .aliases import NORMALISED, normalise

log = logging.getLogger("docs")

FIELDS = ["partNumber", "partName", "material", "process", "overhead", "tooling", "logistics", "margin", "totalUnitPrice"]
AMOUNTS = FIELDS[2:]
COMPONENTS = AMOUNTS[:-1]
REQUIRED = [f for f in FIELDS if f != "partName"]
SYMBOLS = {"€": "EUR", "$": "USD", "₹": "INR", "¥": "JPY", "£": "GBP"}
REVIEW_CONF = 0.8

# Untrusted-input limits (xlsx bombs): bounded unzip size/ratio, bounded sheet window, bounded concurrency.
MAX_UNCOMPRESSED = 100 * 1024 * 1024  # total bytes across all zip members
MAX_RATIO = 100  # per-member uncompressed/compressed; only checked for members > RATIO_MIN_BYTES
RATIO_MIN_BYTES = 1024 * 1024
MAX_COLS = 64  # columns read per sheet
MAX_ROWS = 5000  # rows read per sheet
_PARSE_SLOTS = threading.BoundedSemaphore(int(os.environ.get("MAX_CONCURRENT_PARSES", "2")))
SLOT_WAIT_S = 30

SEVERITY = {
    "info": ["COLUMN_RENAMED"],
    "warning": ["VALUE_PARSED_FROM_TEXT", "FORMULA_NOT_EVALUATED", "NEGATIVE_VALUE", "TOTAL_UNVERIFIABLE",
                "CURRENCY_NOT_FOUND", "UNKNOWN_PART", "DUPLICATE_PART"],
    "error": ["UNREADABLE_FILE", "UNSUPPORTED_FORMAT", "HEADER_NOT_FOUND", "COLUMN_NOT_FOUND", "MISSING_VALUE",
              "NON_NUMERIC_VALUE", "TOTAL_MISMATCH", "CURRENCY_MISMATCH", "CURRENCY_INCONSISTENT", "PART_NOT_FOUND"],
}
SEVERITY_OF = {code: sev for sev, codes in SEVERITY.items() for code in codes}


class Field(BaseModel):
    field: str
    value: float | str | None = None
    confidence: float
    reason: str | None = None
    cell: str | None = None
    raw: str | None = None


class Flag(BaseModel):
    code: str
    severity: Literal["error", "warning", "info"]
    field: str | None = None
    partNumber: str | None = None
    cell: str | None = None
    message: str
    details: dict = {}


class ColumnMap(BaseModel):
    field: str
    header: str
    column: str
    method: Literal["exact", "alias", "fuzzy"]
    score: int
    confidence: float


class Line(BaseModel):
    partNumber: str | None
    row: int
    fields: list[Field]


class ExtractionResult(BaseModel):
    schemaVersion: str = "1"
    status: Literal["ok", "failed"]
    sheet: str | None = None
    headerRow: int | None = None
    currency: Field
    columnMap: list[ColumnMap] = []
    lines: list[Line] = []
    flags: list[Flag] = []
    needsReview: bool
    processingMs: int = 0


def flag(code: str, message: str, field: str | None = None, part: str | None = None, cell: str | None = None,
         **details: object) -> Flag:
    return Flag(code=code, severity=SEVERITY_OF[code], field=field, partNumber=part, cell=cell, message=message,
                details=details)


def _failed(code: str, message: str) -> ExtractionResult:
    return ExtractionResult(
        status="failed", needsReview=True, flags=[flag(code, message)],
        currency=Field(field="currency", confidence=0.0, reason=message),
    )


def parse_number(text: str) -> float | None:
    """'1,85', '1.234,50', '1,234.50', '€ 12.4' -> float; None if not a number."""
    s = unicodedata.normalize("NFKC", text)
    s = re.sub(r"[€$₹¥£]|\b(?:eur|usd|inr|jpy|gbp)\b|\s", "", s, flags=re.I)
    dots, commas = s.count("."), s.count(",")
    if dots and commas:
        dec = "." if s.rfind(".") > s.rfind(",") else ","
        s = s.replace("," if dec == "." else ".", "").replace(dec, ".")
    elif commas:
        s = s.replace(",", ".") if commas == 1 and len(s.split(",")[1]) <= 2 else s.replace(",", "")
    elif dots > 1:
        s = s.replace(".", "")
    return float(s) if re.fullmatch(r"-?\d+(\.\d+)?", s) else None


def parse_currency(v: object) -> tuple[str, float] | None:
    s = str(v).strip() if v is not None else ""
    if re.fullmatch(r"[A-Za-z]{3}", s):
        return s.upper(), 1.0
    return (SYMBOLS[s], 0.8) if s in SYMBOLS else None


def _blank(v: object) -> bool:
    return v is None or (isinstance(v, str) and not v.strip())


def map_columns(cells: list[tuple[int, str]], threshold: int = 85) -> dict[str, tuple[ColumnMap, int]]:
    """Greedy column assignment by descending score; each column and field used once."""
    cands = []
    for idx, text in cells:
        h = normalise(text)
        if not h:
            continue
        for field, (label, aliases, every) in NORMALISED.items():
            if h == label:
                cands.append((100, 3, field, idx, text, "exact"))
            elif h in aliases:
                cands.append((100, 2, field, idx, text, "alias"))
            else:
                score = max(fuzz.token_set_ratio(h, x) for x in every)
                if score >= threshold:
                    cands.append((score, 1, field, idx, text, "fuzzy"))
    cands.sort(key=lambda c: (-c[0], -c[1]))
    out: dict[str, tuple[ColumnMap, int]] = {}
    used: set[int] = set()
    for score, _, field, idx, text, method in cands:
        if field in out or idx in used:
            continue
        conf = {"exact": 1.0, "alias": 0.95}.get(method) or round(0.6 + 0.3 * (score - threshold) / (100 - threshold), 4)
        out[field] = (ColumnMap(field=field, header=str(text).strip(), column=get_column_letter(idx), method=method,
                                score=round(score), confidence=conf), idx)
        used.add(idx)
    return out


class Cell(NamedTuple):
    value: object
    row: int
    column: int
    number_format: str

    @property
    def coordinate(self) -> str:
        return f"{get_column_letter(self.column)}{self.row}"


def _grid(ws, max_row: int = MAX_ROWS) -> list[list[Cell]]:
    """Read a bounded window of a read-only sheet; never touches cells outside MAX_COLS x max_row."""
    return [
        [Cell(c.value, r, k, getattr(c, "number_format", None) or "General") for k, c in enumerate(row, 1)]
        for r, row in enumerate(ws.iter_rows(min_row=1, max_row=max_row, min_col=1, max_col=MAX_COLS), 1)
    ]


def _check_zip(data: bytes) -> str | None:
    """Reject zip bombs before openpyxl inflates anything; returns an error message or None."""
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        infos = z.infolist()
    if sum(i.file_size for i in infos) > MAX_UNCOMPRESSED:
        return "workbook is too large when uncompressed"
    if any(i.file_size > RATIO_MIN_BYTES and i.file_size > MAX_RATIO * max(i.compress_size, 1) for i in infos):
        return "workbook compression ratio is implausible"
    return None


def _find_header(grid: list[list[Cell]], threshold: int):
    best = None
    for row in grid[:30]:
        cm = map_columns([(c.column, c.value) for c in row if isinstance(c.value, str)], threshold)
        n = sum(1 for f in cm if f != "currency")
        if n >= 4 and (best is None or n > best[0]):
            best = (n, row[0].row, cm)
    return best


def _amount(cell, field: str, col: ColumnMap, formula_of, part: str | None, flags: list[Flag]) -> Field:
    ref, v = cell.coordinate, cell.value
    base = None if col.method == "exact" else f"column '{col.header}' matched by {col.method}"

    def fld(value, conf, reason, raw=None) -> Field:
        return Field(field=field, value=value, confidence=round(conf, 4), reason=reason, cell=ref, raw=raw)

    if _blank(v):
        f = formula_of(cell) if v is None else None
        if isinstance(f, str) and f.startswith("="):
            flags.append(flag("FORMULA_NOT_EVALUATED", f"{field}: formula has no cached value", field, part, ref))
            return fld(None, 0.0, "formula has no cached value", f)
        flags.append(flag("MISSING_VALUE", f"{field}: empty cell", field, part, ref))
        return fld(None, 0.0, "empty cell")
    raw = None
    if isinstance(v, str):
        raw = v
        value = parse_number(v)
        if value is None:
            flags.append(flag("NON_NUMERIC_VALUE", f"{field}: '{v}' is not a number", field, part, ref))
            return fld(None, 0.0, f"not a number: '{v}'", raw)
        conf, reason = col.confidence * 0.7, f"parsed from text '{v}'"
        flags.append(flag("VALUE_PARSED_FROM_TEXT", f"{field}: '{v}' parsed as {value}", field, part, ref, parsed=value))
    elif isinstance(v, (int, float)) and not isinstance(v, bool):
        value, conf, reason = float(v), col.confidence, base
    else:
        flags.append(flag("NON_NUMERIC_VALUE", f"{field}: unsupported cell value", field, part, ref))
        return fld(None, 0.0, "unsupported cell value")
    if value < 0:
        flags.append(flag("NEGATIVE_VALUE", f"{field}: negative value {value}", field, part, ref))
    return fld(value, conf, reason, raw)


def _check_total(fields: dict[str, Field], part: str | None, flags: list[Flag]) -> None:
    tot = fields["totalUnitPrice"]
    present = {k: fields[k].value for k in COMPONENTS if fields[k].value is not None}
    s = sum(present.values())
    if tot.value is None:
        if tot.reason == "empty cell" and len(present) == len(COMPONENTS):
            for f in flags:  # attach the suggestion to the MISSING_VALUE just raised for this total
                if f.code == "MISSING_VALUE" and f.field == "totalUnitPrice" and f.cell == tot.cell:
                    f.details = {"suggested": round(s, 2)}
        return
    t = tot.value
    tol = max(0.01, 0.005 * t)
    if len(present) == len(COMPONENTS):
        bad = abs(s - t) > tol
    else:
        bad = s > t + tol
        if not bad:
            flags.append(flag("TOTAL_UNVERIFIABLE", f"cannot verify total: {len(COMPONENTS) - len(present)} component(s) missing",
                              "totalUnitPrice", part, tot.cell, impliedMissing=round(t - s, 2)))
    if bad:
        flags.append(flag("TOTAL_MISMATCH", f"components sum to {round(s, 2)} but total is {t}", "totalUnitPrice", part,
                          tot.cell, expected=round(s, 2), actual=t))
        tot.confidence = round(tot.confidence * 0.5, 4)
        tot.reason = tot.reason or flags[-1].message


def _label_currency(grid: list[list[Cell]], header_row: int) -> Field | None:
    labels = NORMALISED["currency"][2]
    for row in grid[:15]:
        if row[0].row == header_row:
            continue
        for c in row:
            if isinstance(c.value, str) and max(fuzz.ratio(normalise(c.value), x) for x in labels) >= 85:
                for r in row[c.column:]:
                    if not _blank(r.value):
                        if (p := parse_currency(r.value)):
                            return Field(field="currency", value=p[0], confidence=p[1], cell=r.coordinate, raw=str(r.value),
                                         reason=None if p[1] == 1.0 else f"mapped from symbol '{r.value}'")
                        break
    return None


def _extract(data: bytes, filename: str, expected_currency: str | None, part_numbers: list[str] | None) -> ExtractionResult:
    if filename.lower().endswith(".pdf") or data[:5] == b"%PDF-":
        # extension point extract_pdf(): scanned-PDF extraction (R28) is not built
        return _failed("UNSUPPORTED_FORMAT", "PDF extraction is not supported; the file is stored for manual review")
    try:
        bad = _check_zip(data)
        if bad:
            return _failed("UNREADABLE_FILE", bad)
        wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except Exception as e:  # openpyxl raises many types for corrupt input
        log.warning("unreadable workbook: %s", e)
        return _failed("UNREADABLE_FILE", f"workbook cannot be opened ({type(e).__name__})")
    try:
        return _extract_wb(wb, data, expected_currency, part_numbers)
    finally:
        wb.close()


def _extract_wb(wb, data: bytes, expected_currency: str | None, part_numbers: list[str] | None) -> ExtractionResult:
    threshold = int(os.environ.get("FUZZY_THRESHOLD", "85"))
    named = [w for w in wb.worksheets if normalise(w.title).replace(" ", "") == "costbreakdown"]
    best = None
    for w in named or wb.worksheets:
        h = _find_header(_grid(w, 30), threshold)
        if h and (best is None or h[0] > best[1][0]):
            best = (w, h)
    if best is None:
        return _failed("HEADER_NOT_FOUND", "no header row with at least 4 recognised columns in rows 1-30")
    ws, (_, hr, cm) = best
    grid = _grid(ws)

    formulas: list[list[Cell]] = []  # loaded once, only if a blank amount cell needs a formula check

    def formula_of(cell):
        if not formulas:
            wf = load_workbook(io.BytesIO(data), read_only=True, data_only=False)
            try:
                formulas.extend(_grid(wf[ws.title]))
            finally:
                wf.close()
        return formulas[cell.row - 1][cell.column - 1].value if cell.row <= len(formulas) else None

    flags: list[Flag] = []
    for f in FIELDS + ["currency"]:
        if f in cm and cm[f][0].method != "exact":
            m = cm[f][0]
            flags.append(flag("COLUMN_RENAMED", f"'{m.header}' mapped to {f}", f, None, f"{m.column}{hr}",
                              header=m.header, method=m.method, score=m.score))
        elif f in REQUIRED and f not in cm:
            flags.append(flag("COLUMN_NOT_FOUND", f"no column found for {f}", f))

    lines: list[Line] = []
    cur_values: list[tuple[str, float, str]] = []
    fmt_currency: tuple[str, str] | None = None
    for r in range(hr + 1, len(grid) + 1):
        row = grid[r - 1]
        if all(_blank(c.value) for c in row):
            break
        first = next((c.value for c in row if isinstance(c.value, str) and c.value.strip()), None)
        if first and normalise(first) in {"total", "sum", "grand total"}:
            break
        cell_of = {f: row[cm[f][1] - 1] for f in cm}
        pn_cell = cell_of.get("partNumber")
        pn = None if pn_cell is None or _blank(pn_cell.value) else (
            str(int(pn_cell.value)) if isinstance(pn_cell.value, float) and pn_cell.value.is_integer() else str(pn_cell.value).strip())
        if pn is None and all(f not in cell_of or _blank(cell_of[f].value) for f in AMOUNTS):
            continue
        lflags: list[Flag] = []
        fields: dict[str, Field] = {}
        for f in FIELDS:
            if f not in cm:
                fields[f] = Field(field=f, confidence=0.0, reason="column not found")
                continue
            col, cell = cm[f][0], cell_of[f]
            if f in AMOUNTS:
                fields[f] = _amount(cell, f, col, formula_of, pn, lflags)
                if fmt_currency is None:
                    fmt_currency = next(((code, cell.coordinate) for sym, code in SYMBOLS.items() if sym in cell.number_format), None)
            elif f == "partNumber":
                fields[f] = Field(field=f, value=pn, confidence=col.confidence if pn else 0.0,
                                  reason=None if pn else "empty cell", cell=cell.coordinate)
                if pn is None:
                    lflags.append(flag("MISSING_VALUE", "partNumber: empty cell", f, None, cell.coordinate))
            else:
                txt = None if _blank(cell.value) else str(cell.value).strip()
                fields[f] = Field(field=f, value=txt, confidence=col.confidence, cell=cell.coordinate,
                                  reason=None if txt else "empty cell")
        if "currency" in cell_of and (p := parse_currency(cell_of["currency"].value)):
            cur_values.append((*p, cell_of["currency"].coordinate))
        _check_total(fields, pn, lflags)
        flags += lflags
        lines.append(Line(partNumber=pn, row=r, fields=[fields[f] for f in FIELDS if f in cm or f != "partName"]))

    currency = _label_currency(grid, hr)
    if currency is None and cur_values:
        if len({c for c, _, _ in cur_values}) > 1:
            msg = "currency column holds different currencies"
            flags.append(flag("CURRENCY_INCONSISTENT", msg, "currency", cell=cur_values[0][2]))
            currency = Field(field="currency", confidence=0.0, reason=msg)
        else:
            c, conf, ref = cur_values[0]
            currency = Field(field="currency", value=c, confidence=conf, cell=ref)
    if currency is None and fmt_currency:
        currency = Field(field="currency", value=fmt_currency[0], confidence=0.6, cell=fmt_currency[1],
                         reason="inferred from number format")
    if currency is None:
        msg = "currency not found in the workbook"
        flags.append(flag("CURRENCY_NOT_FOUND", msg, "currency"))
        currency = Field(field="currency", confidence=0.0, reason=msg)
    exp = expected_currency.strip().upper() if expected_currency else None
    if exp and currency.value and currency.value != exp:
        flags.append(flag("CURRENCY_MISMATCH", f"workbook currency {currency.value} differs from RFQ currency {exp}",
                          "currency", None, currency.cell, expected=exp, actual=currency.value))

    wanted = {str(p).strip().upper(): str(p).strip() for p in part_numbers or [] if str(p).strip()}
    if wanted:
        seen: set[str] = set()
        for ln in lines:
            if ln.partNumber is None:
                continue
            k, ref = ln.partNumber.upper(), ln.fields[0].cell
            if k in seen:
                flags.append(flag("DUPLICATE_PART", f"{ln.partNumber} appears more than once", "partNumber", ln.partNumber, ref))
            seen.add(k)
            if k not in wanted:
                flags.append(flag("UNKNOWN_PART", f"{ln.partNumber} is not part of this RFQ", "partNumber", ln.partNumber, ref))
        for k, p in wanted.items():
            if k not in seen:
                flags.append(flag("PART_NOT_FOUND", f"expected part {p} is missing from the workbook", "partNumber", p))

    # a flagged field without its own reason borrows the flag message
    why = {}
    for f in flags:
        if f.severity != "info" and f.field:
            why.setdefault((f.partNumber, f.field), f.message)
    currency.reason = currency.reason or why.get((None, "currency"))
    for ln in lines:
        for fld in ln.fields:
            fld.reason = fld.reason or why.get((ln.partNumber, fld.field))

    review = any(f.severity != "info" for f in flags) or any(f.confidence < REVIEW_CONF for ln in lines for f in ln.fields)
    return ExtractionResult(
        status="ok", sheet=ws.title, headerRow=hr, currency=currency, columnMap=[cm[f][0] for f in FIELDS + ["currency"] if f in cm],
        lines=lines, flags=flags, needsReview=review,
    )


def extract(data: bytes, filename: str = "", expected_currency: str | None = None,
            part_numbers: list[str] | None = None) -> ExtractionResult:
    t0 = time.perf_counter()
    try:
        if not _PARSE_SLOTS.acquire(timeout=SLOT_WAIT_S):
            return _failed("UNREADABLE_FILE", "service busy; retry shortly")
        try:
            res = _extract(data, filename, expected_currency, part_numbers)
        finally:
            _PARSE_SLOTS.release()
    except Exception:  # contract: never fail with 500 on bad content
        log.exception("extraction crashed")
        res = _failed("UNREADABLE_FILE", "workbook could not be processed")
    res.processingMs = int((time.perf_counter() - t0) * 1000)
    return res
