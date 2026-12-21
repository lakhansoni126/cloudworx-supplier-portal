import json
import logging
import os

from fastapi import FastAPI, File, Form, HTTPException, UploadFile

from .extract import ExtractionResult, extract

logging.basicConfig(level=os.environ.get("LOG_LEVEL", "info").upper())
VERSION = "1.0.0"
app = FastAPI(title="Cost breakdown document service", version=VERSION)


@app.get("/health")
def health() -> dict:
    return {"ok": True, "version": VERSION}


@app.post("/extract", response_model=ExtractionResult)
def extract_endpoint(
    file: UploadFile | None = File(None),
    expected_currency: str | None = Form(None),
    part_numbers: str | None = Form(None),
) -> ExtractionResult:
    if file is None:
        raise HTTPException(400, "file is required")
    limit = int(os.environ.get("MAX_FILE_MB", "30")) * 1024 * 1024
    data = file.file.read(limit + 1)  # ponytail: reads up to limit into memory; stream to disk if limit grows
    if len(data) > limit:
        raise HTTPException(413, f"file exceeds {limit // 1024 // 1024} MB")
    parts = None
    if part_numbers:
        try:
            parts = json.loads(part_numbers)
        except json.JSONDecodeError:
            parts = None
        if not isinstance(parts, list):
            raise HTTPException(400, "part_numbers must be a JSON array of strings")
    return extract(data, file.filename or "", expected_currency or None, parts)
