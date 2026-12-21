"""Generate the sample cost-breakdown workbooks (CONTRACTS 6.4). Literal numbers only, no formulas.

Run with the docs-service venv: services/docs/.venv/Scripts/python seed/make_samples.py [out_dir]
"""
import random
import sys
from pathlib import Path

from openpyxl import Workbook
from openpyxl.worksheet.datavalidation import DataValidation

HEADERS = ["Part Number", "Part Name", "Material", "Process", "Overhead", "Tooling", "Logistics", "Margin", "Total Unit Price"]
ROW = ["BRK-1001", "Engine mount bracket", 12.40, 6.10, 2.00, 1.20, 1.85, 2.50, 26.05]


def template_sheet(title: str, currency: str | None, row: list) -> Workbook:
    wb = Workbook()
    ws = wb.active
    ws.title = "CostBreakdown"
    ws["A1"], ws["A2"], ws["A3"], ws["A4"] = title, "Supplier", "RFQ", "Currency"
    ws["B2"], ws["B3"], ws["B4"] = "Apex Castings", "RFQ-2026-0001", currency
    dv = DataValidation(type="list", formula1='"EUR,USD,INR,JPY"', allow_blank=True)
    ws.add_data_validation(dv)
    dv.add("B4")
    for i, h in enumerate(HEADERS, 1):
        ws.cell(6, i, h)
    if row:
        for i, v in enumerate(row, 1):
            ws.cell(7, i, v)
    ins = wb.create_sheet("Instructions")
    for line in ["Fill one row per part, one unit price breakdown per row.",
                 "Pick the currency in cell B4. All amounts are per unit in that currency.",
                 "Margin is an amount, not a percentage. Total Unit Price is the sum of the six components."]:
        ins.append([line])
    return wb


def renamed() -> Workbook:
    wb = Workbook()
    ws = wb.active
    ws.title = "CostBreakdown"
    ws["A1"], ws["A2"], ws["A3"] = "Cost breakdown", "Supplier", "RFQ"
    ws["B2"], ws["B3"] = "Apex Castings", "RFQ-2026-0001"
    ws["D2"], ws["E2"] = "Currency:", "EUR"
    ws["A6"], ws["A7"] = "Note: prices ex-works", "Valid for 90 days"
    heads = ["Part No.", "Description", "Unit Price Total", "Raw Material Cost", "Profit", "Freight & Packing",
             "Tool Amortisation", "OH", "Conversion Cost", "Remarks"]
    vals = ["BRK-1001", "Engine mount bracket", 26.05, 12.40, 2.50, 1.85, 1.20, 2.00, 6.10, "Quoted ex-works"]
    for i, (h, v) in enumerate(zip(heads, vals), 1):
        ws.cell(8, i, h)
        ws.cell(9, i, v)
    return wb


def build(out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    template_sheet("Cost breakdown template", None, []).save(out / "template_cost_breakdown.xlsx")
    template_sheet("Cost breakdown", "EUR", ROW).save(out / "sample_clean.xlsx")
    renamed().save(out / "sample_renamed.xlsx")
    messy = list(ROW)
    messy[5], messy[6], messy[8] = None, "1,85", 20.00
    template_sheet("Cost breakdown", "USD", messy).save(out / "sample_messy.xlsx")
    (out / "sample_broken.xlsx").write_bytes(random.Random(2026).randbytes(2048))


if __name__ == "__main__":
    build(Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "samples")
