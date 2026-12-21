import importlib.util
import io
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from openpyxl import Workbook

from app.aliases import lookup, normalise
from app.main import app

ROOT = Path(__file__).resolve().parents[3]
client = TestClient(app)


@pytest.fixture(scope="session")
def samples(tmp_path_factory) -> Path:
    spec = importlib.util.spec_from_file_location("make_samples", ROOT / "seed" / "make_samples.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    out = tmp_path_factory.mktemp("samples")
    mod.build(out)
    return out


def post(data: bytes, name: str = "q.xlsx", **form) -> dict:
    r = client.post("/extract", files={"file": (name, data)}, data=form)
    assert r.status_code == 200, r.text
    return r.json()


def run(samples: Path, name: str, **form) -> dict:
    return post((samples / name).read_bytes(), name, **form)


def codes(res: dict) -> set[str]:
    return {f["code"] for f in res["flags"]}


def values(res: dict) -> dict:
    return {f["field"]: f["value"] for f in res["lines"][0]["fields"]}


def workbook(rows: list[list], currency: str = "EUR") -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "CostBreakdown"
    ws["A1"], ws["B1"] = "Currency", currency
    ws.append(["Part Number", "Material", "Process", "Overhead", "Tooling", "Logistics", "Margin", "Total Unit Price"])
    for r in rows:
        ws.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_health():
    assert client.get("/health").json() == {"ok": True, "version": "1.0.0"}


def test_clean(samples):
    res = run(samples, "sample_clean.xlsx", expected_currency="EUR")
    assert res["status"] == "ok" and res["flags"] == [] and res["needsReview"] is False
    assert res["currency"]["value"] == "EUR" and res["currency"]["confidence"] == 1.0
    assert all(f["confidence"] == 1.0 and f["reason"] is None for f in res["lines"][0]["fields"])
    assert values(res)["totalUnitPrice"] == 26.05 and res["sheet"] == "CostBreakdown" and res["headerRow"] == 6


def test_renamed(samples):
    clean = values(run(samples, "sample_clean.xlsx"))
    res = run(samples, "sample_renamed.xlsx", expected_currency="EUR")
    assert values(res) == clean and res["headerRow"] == 8 and res["currency"]["value"] == "EUR"
    assert {m["method"] for m in res["columnMap"]} >= {"alias", "fuzzy"}
    assert {m["field"] for m in res["columnMap"]} == set(clean)
    assert codes(res) == {"COLUMN_RENAMED"}
    renamed = {f["field"] for f in res["flags"]}
    assert renamed == set(clean)
    assert "Remarks" not in {m["header"] for m in res["columnMap"]}


def test_messy(samples):
    res = run(samples, "sample_messy.xlsx", expected_currency="EUR")
    assert codes(res) == {"MISSING_VALUE", "VALUE_PARSED_FROM_TEXT", "TOTAL_MISMATCH", "CURRENCY_MISMATCH"}
    by = {f["code"]: f for f in res["flags"]}
    assert by["MISSING_VALUE"]["field"] == "tooling" and by["MISSING_VALUE"]["cell"] == "F7"
    assert by["VALUE_PARSED_FROM_TEXT"]["field"] == "logistics" and values(res)["logistics"] == 1.85
    assert by["TOTAL_MISMATCH"]["details"] == {"expected": 24.85, "actual": 20.0}
    assert res["needsReview"] is True


def test_messy_without_expected_currency(samples):
    assert "CURRENCY_MISMATCH" not in codes(run(samples, "sample_messy.xlsx"))


def test_broken(samples):
    res = run(samples, "sample_broken.xlsx")
    assert res["status"] == "failed" and [f["code"] for f in res["flags"]] == ["UNREADABLE_FILE"]


def test_template_has_no_lines(samples):
    res = run(samples, "template_cost_breakdown.xlsx")
    assert res["status"] == "ok" and res["lines"] == []


def test_pdf_unsupported():
    res = post(b"%PDF-1.7 fake", "quote.pdf")
    assert res["status"] == "failed" and [f["code"] for f in res["flags"]] == ["UNSUPPORTED_FORMAT"]


def test_header_not_found():
    wb = Workbook()
    wb.active.append(["hello", "world"])
    buf = io.BytesIO()
    wb.save(buf)
    res = post(buf.getvalue())
    assert res["status"] == "failed" and [f["code"] for f in res["flags"]] == ["HEADER_NOT_FOUND"]


def test_part_numbers(samples):
    res = run(samples, "sample_clean.xlsx", part_numbers=json.dumps(["BRK-1002"]))
    assert codes(res) == {"PART_NOT_FOUND", "UNKNOWN_PART"}


def test_duplicate_part():
    res = post(workbook([["A", 1, 1, 1, 1, 1, 1, 6], ["A", 1, 1, 1, 1, 1, 1, 6]]), part_numbers='["A"]')
    assert codes(res) == {"DUPLICATE_PART"}


def test_formula_not_evaluated():
    res = post(workbook([["A", 1, 1, 1, 1, 1, 1, "=SUM(B3:G3)"]]))
    assert "FORMULA_NOT_EVALUATED" in codes(res)
    assert res["lines"][0]["fields"][-1]["value"] is None


def test_total_missing_suggests_sum():
    res = post(workbook([["A", 1, 1, 1, 1, 1, 1, None]]))
    f = next(f for f in res["flags"] if f["code"] == "MISSING_VALUE")
    assert f["field"] == "totalUnitPrice" and f["details"] == {"suggested": 6.0}


def test_total_unverifiable_and_non_numeric_and_negative():
    res = post(workbook([["A", 1, 1, 1, None, 1, 1, 10], ["B", "n/a", 1, 1, 1, 1, -1, 3]]))
    assert {"TOTAL_UNVERIFIABLE", "NON_NUMERIC_VALUE", "NEGATIVE_VALUE", "MISSING_VALUE"} <= codes(res)
    unv = next(f for f in res["flags"] if f["code"] == "TOTAL_UNVERIFIABLE")
    assert unv["details"] == {"impliedMissing": 5.0}


def test_total_tolerance():
    assert post(workbook([["A", 1, 1, 1, 1, 1, 1, 6.02]]))["flags"] == []


def test_currency_not_found_and_inconsistent_and_format():
    wb = Workbook()
    ws = wb.active
    ws.append(["Part Number", "Material", "Process", "Overhead", "Tooling", "Logistics", "Margin", "Total Unit Price", "Currency"])
    ws.append(["A", 1, 1, 1, 1, 1, 1, 6, "EUR"])
    ws.append(["B", 1, 1, 1, 1, 1, 1, 6, "USD"])
    buf = io.BytesIO()
    wb.save(buf)
    assert "CURRENCY_INCONSISTENT" in codes(post(buf.getvalue()))
    ws["I3"] = "EUR"
    buf = io.BytesIO()
    wb.save(buf)
    assert post(buf.getvalue())["currency"]["value"] == "EUR"
    wb2 = Workbook()
    wb2.active.append(["Part Number", "Material", "Process", "Overhead", "Tooling", "Logistics", "Margin", "Total Unit Price"])
    wb2.active.append(["A", 1, 1, 1, 1, 1, 1, 6])
    buf = io.BytesIO()
    wb2.save(buf)
    assert codes(post(buf.getvalue())) == {"CURRENCY_NOT_FOUND"}
    wb2.active["B2"].number_format = '#,##0.00 "€"'
    buf = io.BytesIO()
    wb2.save(buf)
    res = post(buf.getvalue())
    assert res["currency"]["value"] == "EUR" and res["currency"]["confidence"] == 0.6


def test_column_not_found():
    wb = Workbook()
    wb.active.append(["Part Number", "Material", "Process", "Overhead", "Tooling", "Logistics", "Total Unit Price"])
    wb.active.append(["A", 1, 1, 1, 1, 1, 5])
    buf = io.BytesIO()
    wb.save(buf)
    res = post(buf.getvalue())
    nf = [f for f in res["flags"] if f["code"] == "COLUMN_NOT_FOUND"]
    assert [f["field"] for f in nf] == ["margin"]


def test_text_numbers():
    res = post(workbook([["A", "1.234,50", "1,234.50", "€ 2,5", "3", "x", 1, 1]]))
    v = values(res)
    assert (v["material"], v["process"], v["overhead"], v["tooling"], v["logistics"]) == (1234.5, 1234.5, 2.5, 3.0, None)


def test_normalise_and_aliases():
    assert normalise("Total Unit Price (EUR)") == "total unit price"
    assert normalise("  Part  #. ") == "part no"
    assert normalise("Freight & Packing") == "freight packing"
    assert lookup("Part No.") == ("partNumber", "alias")
    assert lookup("MATERIAL") == ("material", "exact")
    assert lookup("Tool Amortisation") == ("tooling", "alias")
    assert lookup("something else") is None


def test_no_file_and_bad_part_numbers():
    assert client.post("/extract", data={"expected_currency": "EUR"}).status_code == 400
    r = client.post("/extract", files={"file": ("a.xlsx", b"x")}, data={"part_numbers": "nope"})
    assert r.status_code == 400


def test_too_large(monkeypatch):
    monkeypatch.setenv("MAX_FILE_MB", "1")
    r = client.post("/extract", files={"file": ("a.xlsx", b"0" * (1024 * 1024 + 1))})
    assert r.status_code == 413


def test_zip_bomb_rejected():
    import zipfile

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("xl/worksheets/sheet1.xml", b"\0" * (20 * 1024 * 1024))
    res = post(buf.getvalue())
    assert res["status"] == "failed" and codes(res) == {"UNREADABLE_FILE"}


def test_huge_dimension_sheet_is_fast():
    import time

    wb = Workbook()
    ws = wb.active
    ws["XFD1"] = "x"
    ws["A100000"] = "y"
    buf = io.BytesIO()
    wb.save(buf)
    t0 = time.perf_counter()
    res = post(buf.getvalue())
    assert time.perf_counter() - t0 < 2
    assert codes(res) == {"HEADER_NOT_FOUND"}
