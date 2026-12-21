"""Generates the Part B diagrams as plain SVG (no network, no graphviz).

Run: python docs/diagrams/make_diagrams.py   -> writes docs/diagrams/*.svg
Edit the data in each function to change a diagram; the SVGs are also editable by hand.
"""
from __future__ import annotations

import html
from pathlib import Path

OUT = Path(__file__).resolve().parent
FONT = "Segoe UI, Arial, Helvetica, sans-serif"

# styles: built in Part C (blue), production design only (orange, dashed), store (green), client system (grey)
STYLES = {
    "built": dict(fill="#e8f1fb", stroke="#2b6cb0", dash=None),
    "future": dict(fill="#fff6ea", stroke="#c05621", dash="6 4"),
    "store": dict(fill="#eaf7ee", stroke="#2f855a", dash=None),
    "store_f": dict(fill="#eaf7ee", stroke="#c05621", dash="6 4"),
    "client": dict(fill="#f2f2f2", stroke="#4a5568", dash=None),
    "user": dict(fill="#ffffff", stroke="#1a202c", dash=None),
}


def esc(s: str) -> str:
    return html.escape(s, quote=False)


class Svg:
    def __init__(self, w: int, h: int):
        self.w, self.h, self.parts = w, h, []

    def add(self, s: str) -> None:
        self.parts.append(s)

    def text(self, x, y, s, size=12, weight="normal", anchor="start", color="#1a202c", italic=False):
        st = ' font-style="italic"' if italic else ""
        self.add(f'<text x="{x:.1f}" y="{y:.1f}" font-size="{size}" font-weight="{weight}" text-anchor="{anchor}" fill="{color}"{st}>{esc(s)}</text>')

    def rect(self, x, y, w, h, fill="#fff", stroke="#000", dash=None, rx=6, sw=1.4):
        d = f' stroke-dasharray="{dash}"' if dash else ""
        self.add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"{d}/>')

    def box(self, x, y, w, h, title, lines=(), style="built", size=12):
        s = STYLES[style]
        self.rect(x, y, w, h, s["fill"], s["stroke"], s["dash"])
        self.text(x + w / 2, y + 17, title, size=size + 0.5, weight="bold", anchor="middle")
        for i, ln in enumerate(lines):
            self.text(x + w / 2, y + 33 + i * 14, ln, size=size - 1.5, anchor="middle", color="#2d3748")

    def zone(self, x, y, w, h, label, color="#718096", fill="none"):
        self.add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="10" fill="{fill}" stroke="{color}" stroke-width="1.6" stroke-dasharray="10 5"/>')
        self.text(x + 10, y + 16, label, size=12, weight="bold", color=color)

    def line(self, pts, label=None, dash=False, both=False, color="#2d3748", lpos=0.5, ldx=0, ldy=-4, lanchor="middle", lsize=10.5):
        d = " ".join(("M" if i == 0 else "L") + f"{x:.1f},{y:.1f}" for i, (x, y) in enumerate(pts))
        da = ' stroke-dasharray="5 4"' if dash else ""
        ms = ' marker-start="url(#arrs)"' if both else ""
        self.add(f'<path d="{d}" fill="none" stroke="{color}" stroke-width="1.3"{da} marker-end="url(#arr)"{ms}/>')
        if label:
            # label on the longest segment
            segs = list(zip(pts, pts[1:]))
            (x1, y1), (x2, y2) = max(segs, key=lambda s: abs(s[1][0] - s[0][0]) + abs(s[1][1] - s[0][1]))
            lx, ly = x1 + (x2 - x1) * lpos + ldx, y1 + (y2 - y1) * lpos + ldy
            for i, part in enumerate(label.split("\n")):
                self.label(lx, ly + i * 12.5, part, lanchor, lsize)

    def label(self, x, y, s, anchor="middle", size=10.5):
        w = len(s) * size * 0.53 + 6
        bx = x - w / 2 if anchor == "middle" else (x - 3 if anchor == "start" else x - w + 3)
        self.add(f'<rect x="{bx:.1f}" y="{y - size + 1:.1f}" width="{w:.1f}" height="{size + 3:.1f}" fill="#ffffff" fill-opacity="0.92"/>')
        self.text(x, y, s, size=size, anchor=anchor, color="#4a5568")

    def save(self, name: str) -> None:
        head = (
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.w} {self.h}" width="{self.w}" height="{self.h}" font-family="{FONT}">'
            '<defs>'
            '<marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#2d3748"/></marker>'
            '<marker id="arrs" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#2d3748"/></marker>'
            '<marker id="arro" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10" fill="none" stroke="#2d3748" stroke-width="1.5"/></marker>'
            '</defs><rect width="100%" height="100%" fill="#ffffff"/>'
        )
        (OUT / name).write_text(head + "\n".join(self.parts) + "</svg>\n", encoding="utf-8")


def legend(s: Svg, x, y, items):
    for i, (style, text) in enumerate(items):
        st = STYLES[style]
        s.rect(x, y + i * 20, 26, 14, st["fill"], st["stroke"], st["dash"], rx=3)
        s.text(x + 34, y + i * 20 + 11, text, size=11)


# ----------------------------------------------------------------------------- B1 architecture
def architecture() -> None:
    s = Svg(1000, 1160)
    s.text(500, 24, "B1. Supplier Portal: production architecture (protocol on every connection)", 16, "bold", "middle")

    s.zone(20, 40, 960, 92, "Internet (supplier offices, slow links)", "#2b6cb0")
    s.box(360, 66, 280, 56, "Supplier browser", ["React SPA + three.js viewer"], "user")
    s.box(700, 66, 250, 56, "Supplier e-mail client", ["gets links only, no quote data;", "sent by client mail server (SMTP/TLS)"], "user", 11.5)

    s.zone(20, 148, 960, 96, "Client DMZ: supplier-facing edge", "#c53030", "#fff5f5")
    s.box(360, 172, 280, 62, "Edge reverse proxy / WAF", ["TLS termination, IP + rate limits,", "body size cap, only /, /api, /socket.io, /auth"], "future", 11.5)

    s.zone(20, 262, 960, 610, "Client internal network (no public cloud, no external AI)", "#2f855a")
    # row 1: entry
    s.box(40, 290, 200, 56, "Staff browser", ["200 internal users"], "user")
    s.box(360, 290, 280, 56, "Ingress: nginx", ["SPA static files, /api and /socket.io proxy"], "built")
    s.box(740, 290, 220, 62, "Identity broker (Keycloak)", ["staff realm: client directory", "supplier realm: local + MFA"], "future", 11.5)
    # row 2: app
    s.box(220, 410, 280, 72, "Express API (x2, stateless)", ["REST + socket.io, authN/Z,", "supplier scoping, audit in same tx"], "built")
    s.box(560, 410, 300, 72, "Job worker (x2)", ["Mongo-backed jobs: reminder, close,", "escalation, extract, e-mail, PLM/ERP sync"], "built")
    # row 3: processing
    s.box(40, 560, 190, 62, "AV scanner", ["ClamAV clamd, internal", "signature mirror"], "future", 11.5)
    s.box(260, 560, 230, 62, "Document service", ["FastAPI: xlsx parse, map, validate;", "OCR + PDF path"], "built", 11.5)
    s.box(520, 560, 220, 62, "AI inference (GPU)", ["vLLM: vision-language model,", "OpenAI-style HTTP API"], "future", 11.5)
    s.box(770, 560, 160, 62, "3D model pipeline", ["gltf-transform: LOD,", "Meshopt, KTX2"], "future", 11.5)
    # row 4: data
    s.box(120, 700, 300, 70, "MongoDB 7 replica set (3 nodes)", ["system of record, jobs, hash-chained", "audit; majority writes, transactions"], "store")
    s.box(470, 700, 280, 70, "Object store (MinIO, S3 API)", ["quarantine / documents / models;", "SSE encryption, object lock"], "store_f")
    s.box(780, 700, 150, 62, "Monitoring", ["Prometheus, Grafana,", "Loki, Alertmanager"], "future", 11)
    s.box(780, 784, 150, 52, "Backup storage", ["PBM PITR, file copies"], "future", 11)

    s.zone(20, 890, 960, 90, "", "#4a5568", "#f7f7f7")
    s.text(622, 906, "Client systems: read-only, allow-listed", 11, "bold", color="#4a5568")
    s.box(45, 914, 200, 56, "PLM", ["part requirements, CAD"], "client")
    s.box(275, 914, 200, 56, "ERP", ["supplier + purchase data"], "client")
    s.box(505, 914, 200, 56, "SMTP relay", ["client mail server"], "client")
    s.box(735, 914, 220, 56, "Corporate directory", ["AD / Entra ID"], "client")

    # edges: internet -> edge -> ingress / keycloak
    s.line([(500, 122), (500, 172)], "HTTPS 443 + WSS (TLS 1.2+)", ldy=-6)
    s.line([(500, 234), (500, 290)], "HTTPS (re-encrypted)", ldy=-2)
    s.line([(640, 203), (850, 203), (850, 290)], "HTTPS /auth (supplier login)", lpos=0.5, ldy=-5)
    s.line([(240, 318), (360, 318)], "HTTPS 443 + WSS", ldy=-6)
    # staff -> keycloak (OIDC), keycloak -> api (JWKS)
    s.line([(180, 346), (180, 366), (720, 366), (720, 330), (740, 330)], None)
    s.label(300, 370, "OIDC code flow + PKCE (HTTPS)", "middle", 10.5)
    s.line([(900, 352), (900, 392), (470, 392), (470, 410)], None)
    s.label(690, 396, "JWKS / token check (HTTPS)", "middle", 10.5)
    s.line([(440, 346), (440, 410)], None)
    s.label(436, 386, "HTTP/1.1 + WS, TLS", "end", 10.5)
    s.line([(500, 446), (560, 446)], None, dash=True)
    s.label(530, 470, "via jobs", "middle", 10)
    # api -> av, api -> mongo, api -> minio
    s.line([(240, 482), (240, 530), (135, 530), (135, 560)], "clamd TCP 3310", lpos=0.5, ldy=-4)
    s.line([(300, 482), (300, 700)], "Mongo wire 27017, TLS", ldx=4, ldy=60, lanchor="start")
    s.line([(450, 482), (450, 515), (560, 515), (560, 700)], None)
    s.label(605, 668, "S3 over HTTPS", "middle", 10.5)
    # worker -> docs, docs -> gpu, worker -> pipeline, worker -> mongo
    s.line([(640, 482), (640, 535), (400, 535), (400, 560)], "HTTP POST /extract (mTLS)", lpos=0.6, ldy=-4)
    s.line([(490, 600), (520, 600)], None)
    s.label(505, 645, "HTTP /v1/chat (JSON schema)", "middle", 10)
    s.line([(830, 482), (830, 560)], "job + S3", ldx=4, ldy=0, lanchor="start")
    s.line([(700, 482), (700, 500), (760, 500), (760, 690), (420, 690), (420, 700)], None)
    s.label(760, 520, "Mongo wire", "middle", 10)
    s.line([(855, 762), (855, 784)], None, dash=True)
    # worker -> PLM / ERP / SMTP (lane x=945)
    s.line([(860, 460), (945, 460), (945, 870), (605, 870), (605, 914)], None)
    s.line([(605, 870), (375, 870), (375, 914)], None)
    s.line([(375, 870), (145, 870), (145, 914)], None)
    s.label(145, 862, "PLM REST, HTTPS, read-only", "middle", 10)
    s.label(375, 862, "ERP OData, HTTPS, read-only", "middle", 10)
    s.label(605, 862, "SMTP 587 STARTTLS", "middle", 10)
    # keycloak -> directory (lane x=970)
    s.line([(960, 321), (970, 321), (970, 900), (900, 900), (900, 914)], None, dash=True)
    s.label(970, 640, "federation", "end", 10)
    s.label(970, 653, "OIDC / LDAPS", "end", 10)

    legend(s, 40, 1000, [
        ("built", "Built and running in Part C (docker compose): web/nginx, API + worker (one process), docs service, MongoDB (1-node replica set)"),
        ("store", "Data store built in Part C (Part C files: local volume instead of MinIO)"),
        ("future", "Production design only (not built in Part C)"),
        ("client", "Existing client system"),
    ])
    s.text(40, 1100, "Every internal hop is TLS. Monitoring scrapes /metrics (HTTP) on every service and receives logs; omitted as arrows for legibility.", 11, color="#4a5568")
    s.text(40, 1118, "Supplier accounts never touch the corporate directory. Staff and supplier tokens come from different realms with different signing keys.", 11, color="#4a5568")
    s.text(40, 1136, "Ports in the Part C demo: web 8080, api 4000, docs 8000, mongo 27017. In production only the edge publishes 443 to the internet.", 11, color="#4a5568")
    s.save("architecture.svg")


# ----------------------------------------------------------------------------- data model
def data_model() -> None:
    s = Svg(1000, 760)
    s.text(500, 24, "MongoDB collections: embedded parts in the box, references as arrows", 16, "bold", "middle")

    def coll(x, y, w, name, fields, style="built"):
        h = 26 + 14 * len(fields) + 6
        st = STYLES[style]
        s.rect(x, y, w, h, st["fill"], st["stroke"], st["dash"])
        s.add(f'<rect x="{x}" y="{y}" width="{w}" height="22" rx="6" fill="{st["stroke"]}"/>')
        s.text(x + 8, y + 16, name, 12.5, "bold", color="#ffffff")
        for i, f in enumerate(fields):
            s.text(x + 8, y + 37 + i * 14, f, 10.5, color="#1a202c")
        return (x, y, w, h)

    sup = coll(20, 44, 230, "suppliers", ["state: candidate|approved|active|blocked", "stateBeforeBlock?, blockedReason?", "sites[] {siteId, city, supplierCode}", "contacts[], commodities[]", "idx: {state, name}"])
    usr = coll(20, 190, 230, "users", ["email (unique), role, supplierId?", "locale, passwordHash (Part C only)", "idx: {email} uniq, {supplierId}"])
    prt = coll(20, 300, 230, "parts (PLM snapshot)", ["partNumber (uniq), revision, plmRef", "model {fileName, sizeBytes, triangles}", "prod: syncedAt, lods[]"])
    rfq = coll(290, 44, 250, "rfqs", ["number (uniq), status, round, currency", "deadlineAt (UTC instant), quantity", "partsSnapshot[] (copied, not referenced)", "bidList[] {supplierId, addedBy}", "bidListApprovalId?, awardId?, buyerId", "idx: {bidList.supplierId, status}", "idx: {status, _id:-1}"])
    quo = coll(290, 230, 250, "quotes (= invitation)", ["rfqId, supplierId (uniq pair)", "status: invited|submitted|no_response|", "  awarded|not_awarded", "latestVersionId, latestVersionNo", "documents[] {fileId, kind}", "idx: {supplierId, createdAt:-1}"])
    ver = coll(580, 44, 400, "quoteVersions (immutable after write)", ["quoteId, rfqId, supplierId, versionNo, round, fileId", "extraction {status, attempts, lastError, durationMs}", "result {currency, columnMap[], lines[].fields[], flags[]}  never edited", "corrections[] {partNumber, field, originalValue, value, by, at}", "review {status: pending|confirmed, confirmedBy}", "needsReview, pendingCount, totals, rawTotals (for lists)", "idx: {quoteId, versionNo} uniq; {rfqId, supplierId, versionNo:-1}"])
    fil = coll(580, 200, 190, "files (metadata)", ["supplierId, rfqId, quoteId, kind", "sha256, sizeBytes, storagePath", "= {supplierId}/{fileId}", "prod: scan {status, engine}"])
    com = coll(790, 200, 190, "comments", ["rfqId, partId, supplierId", "  (thread key), authorRole, body", "pin {nodeName, point, normal}", "idx: {rfqId, supplierId, createdAt}"])
    apr = coll(290, 400, 250, "approvals", ["kind: bidlist|award, rfqId, targetId", "status, dueAt (working days)", "escalated, escalatedAt, decidedBy", "prod: steps[] {role, assignee, dueAt}", "idx: {status, dueAt}, {rfqId}"])
    awd = coll(580, 330, 190, "awards", ["rfqId, round, rationale", "splits[] {supplierId,", "  quoteVersionId, sharePct}", "status, approvalId"])
    aud = coll(790, 330, 190, "auditLog (append-only)", ["seq (uniq), at, actor, action", "entity {type, id}, from, to", "rfqId?, supplierId?, data", "prevHash, hash = sha256(...)", "idx: {seq}, {rfqId, seq}"])
    job = coll(20, 410, 230, "jobs", ["type, runAt, status, attempts", "maxAttempts, lockedUntil", "dedupeKey (uniq), payload", "idx: {status, runAt}"])
    oth = coll(20, 530, 230, "notifications, counters, settings", ["notifications: userId, channel", "  inapp|email (outbox)", "counters: audit seq + lastHash,", "  rfqNumber, supplierCode"])
    # production-only collections
    reg = coll(290, 560, 250, "registrations (production)", ["supplierId, dueAt (30 days)", "steps{company, sites, bank, contacts,", "  commodities, documents, review}", "  each {status, data, review OK/NOT_OK}"], "future")
    ass = coll(580, 470, 190, "assessments (production)", ["supplierId, scores{quality,", "  engineering, capacity,", "  financial, esg}, evidence[]"], "future")
    alc = coll(790, 470, 190, "allocations (production)", ["commodity, plantId, buyerId,", "managerId, qualityId,", "version, validFrom/To,", "status (change = approval)"], "future")
    itg = coll(580, 580, 400, "integrationCalls, plants (production)", ["integrationCalls: system, op, user, duration, status (logged access)", "plants: timeZone, holiday calendar (working-day maths)"], "future")

    ref = dict(dash=True, color="#718096")
    s.line([(290, 260), (250, 140)], **ref)
    s.line([(250, 215), (250, 150)], None, **ref)
    s.line([(415, 230), (415, 200)], None, **ref)
    s.line([(540, 260), (580, 140)], None, **ref)
    s.line([(675, 200), (675, 160)], None, **ref)
    s.line([(415, 400), (415, 360)], None, **ref)
    s.line([(580, 380), (540, 420)], None, **ref)
    s.line([(290, 120), (250, 340)], None, **ref)
    s.text(20, 680, "Arrows: reference by ObjectId (child -> parent). Embedded: sites, contacts, bidList, partsSnapshot, splits, extraction, result, corrections, review.", 11, color="#4a5568")
    s.text(20, 698, "Reasoning: embed what is read with the parent and bounded in size; reference what grows without limit or has its own access rules.", 11, color="#4a5568")
    s.text(20, 716, "Every supplier-owned document carries supplierId, so one filter enforces isolation on every query (see section 6).", 11, color="#4a5568")
    legend(s, 20, 730, [("built", "Built in Part C")])
    legend(s, 220, 730, [("future", "Production design only")])
    s.save("data-model.svg")


# ----------------------------------------------------------------------------- state machines
def states() -> None:
    s = Svg(1000, 470)
    s.text(500, 24, "State machines (encoded as data in apps/api/src/domain/stateMachines.ts)", 16, "bold", "middle")

    def st(x, y, name, w=120, style="built"):
        sty = STYLES[style]
        s.rect(x, y, w, 34, sty["fill"], sty["stroke"], sty["dash"], rx=17)
        s.text(x + w / 2, y + 22, name, 12, "bold", "middle")

    s.text(20, 56, "Supplier", 13, "bold")
    st(30, 80, "Candidate"); st(250, 80, "Approved"); st(470, 80, "Active"); st(250, 170, "Blocked")
    s.line([(150, 97), (250, 97)], "manager approves;\ncodes per site", ldy=-30, lsize=10)
    s.line([(370, 97), (470, 97)], "award approved\n(system)", ldy=-30, lsize=10)
    s.line([(90, 114), (90, 187), (250, 187)], "block (manager, reason)", lpos=0.5, ldy=14, lsize=10)
    s.line([(530, 114), (530, 187), (370, 187)], "block", ldy=14, lsize=10)
    s.line([(300, 114), (300, 170)], None)
    s.line([(330, 170), (330, 114)], None, dash=True)
    s.label(395, 148, "unblock -> previous state", "middle", 10)
    s.text(20, 236, "Anything else -> 409 ILLEGAL_TRANSITION {from, to, allowed}. Updates are conditional on {_id, state: from}.", 11, color="#4a5568")

    s.text(640, 56, "Quote version", 13, "bold")
    st(640, 80, "queued", 90); st(760, 80, "processing", 100); st(890, 60, "done", 80); st(890, 110, "failed", 80)
    s.line([(730, 97), (760, 97)], None)
    s.line([(860, 90), (890, 77)], None)
    s.line([(860, 104), (890, 127)], None)
    s.line([(810, 114), (810, 140), (685, 140), (685, 114)], "5xx / timeout: back off", ldy=14, lsize=10)
    s.line([(930, 144), (930, 175), (660, 175), (660, 114)], "retry (supplier or buyer)", ldy=14, lsize=10)
    s.text(640, 212, "Review: pending -> confirmed (buyer, only when", 11, color="#4a5568")
    s.text(640, 226, "every flagged or low-confidence field is resolved).", 11, color="#4a5568")

    s.text(20, 268, "RFQ", 13, "bold")
    y = 290
    st(20, y, "draft", 90); st(160, y, "pending approval", 140); st(350, y, "approved", 100); st(500, y, "sent", 80)
    st(630, y, "closed", 90); st(770, y, "award_pending", 120); st(900, 380, "awarded", 80); st(20, 380, "cancelled", 100)
    s.line([(110, y + 17), (160, y + 17)], "submit", ldy=-6, lsize=10)
    s.line([(300, y + 17), (350, y + 17)], "approve", ldy=-6, lsize=10)
    s.line([(450, y + 17), (500, y + 17)], "send", ldy=-6, lsize=10)
    s.line([(580, y + 17), (630, y + 17)], "deadline", ldy=-6, lsize=10)
    s.line([(720, y + 17), (770, y + 17)], "award", ldy=-6, lsize=10)
    s.line([(890, y + 34), (940, 380)], "manager approves", ldx=-10, ldy=8, lanchor="end", lsize=10)
    s.line([(230, y), (230, y - 18), (65, y - 18), (65, y)], "reject", lpos=0.5, ldy=-3, lsize=10)
    s.line([(675, y + 34), (675, y + 60), (540, y + 60), (540, y + 34)], "new round (buyer)", ldy=14, lsize=10)
    s.line([(830, y), (830, y - 18), (690, y - 18), (690, y)], "reject", ldy=-3, lsize=10)
    s.line([(500, y + 34), (500, 397), (120, 397)], None, dash=True)
    s.label(330, 392, "cancel (buyer) from draft, pending approval, approved, sent", "middle", 10)
    s.text(20, 445, "Bid list and RFQ fields are editable only in draft; eligibility (Approved or Active) is checked on edit, on approve and on send.", 11, color="#4a5568")
    s.text(20, 462, "Approvals: pending -> approved | rejected; 'escalated' is a flag set by the escalation job after dueAt (working days), not a state.", 11, color="#4a5568")
    s.save("state-machines.svg")


# ----------------------------------------------------------------------------- sequence diagrams
def sequence(name, title, parts, steps, width=1000, col0=70):
    n = len(parts)
    gap = (width - col0 - 62) / (n - 1)
    xs = {k: col0 + i * gap for i, (k, _, _) in enumerate(parts)}
    # height estimate
    y = 100
    layout = []
    for stp in steps:
        lines = stp.get("text", "").split("\n")
        if "div" in stp:
            h = 30
        elif "note" in stp:
            h = 16 + 13 * len(stp["note"].split("\n"))
        elif stp["m"][0] == stp["m"][1]:
            h = 22 + 12.5 * len(lines)
        else:
            h = 12 + 12.5 * len(lines)
        layout.append((y, h))
        y += h + 6
    total = y + 30
    s = Svg(width, int(total))
    s.text(width / 2, 24, title, 15, "bold", "middle")
    for k, lab, style in parts:
        st = STYLES[style]
        w = min(112, gap - 6)
        s.rect(xs[k] - w / 2, 40, w, 42, st["fill"], st["stroke"], st["dash"], rx=5)
        for i, ln in enumerate(lab.split("\n")):
            s.text(xs[k], 57 + i * 13, ln, 11, "bold", "middle")
        s.add(f'<line x1="{xs[k]:.1f}" y1="82" x2="{xs[k]:.1f}" y2="{total - 20:.1f}" stroke="#a0aec0" stroke-width="1" stroke-dasharray="4 4"/>')
    for stp, (y, h) in zip(steps, layout):
        if "div" in stp:
            s.add(f'<rect x="10" y="{y + 4}" width="{width - 20}" height="20" fill="#edf2f7"/>')
            s.text(18, y + 18, stp["div"], 11.5, "bold", color="#2d3748")
            continue
        if "note" in stp:
            a, b = stp["over"] if isinstance(stp["over"], tuple) else (stp["over"], stp["over"])
            x1, x2 = min(xs[a], xs[b]) - 56, max(xs[a], xs[b]) + 56
            nl = stp["note"].split("\n")
            wneed = max(len(t) for t in nl) * 10.5 * 0.58 + 16
            if x2 - x1 < wneed:
                c = (x1 + x2) / 2
                x1, x2 = c - wneed / 2, c + wneed / 2
            x1, x2 = max(8, x1), min(width - 8, x2)
            color = stp.get("color", "#fefcbf")
            s.rect(x1, y + 2, x2 - x1, h - 2, color, "#b7791f" if color == "#fefcbf" else "#718096", None, rx=3, sw=0.8)
            for i, t in enumerate(nl):
                s.text(x1 + 8, y + 15 + i * 13, t, 10.5, color="#1a202c")
            continue
        a, b, text = stp["m"]
        lines = text.split("\n")
        dash = stp.get("ret", False)
        if a == b:
            x = xs[a]
            yy = y + 12.5 * len(lines) + 2
            s.add(f'<path d="M{x:.1f},{yy:.1f} h28 v14 h-28" fill="none" stroke="#2d3748" stroke-width="1.2" marker-end="url(#arr)"/>')
            tw = max(len(t) for t in lines) * 10.5 * 0.53
            right = x + 6 + tw > width - 8
            for i, t in enumerate(lines):
                s.text(x - 6 if right else x + 6, y + 10 + i * 12.5, t, 10.5, anchor="end" if right else "start", color="#1a202c")
            continue
        x1, x2 = xs[a], xs[b]
        yy = y + 12.5 * len(lines) + 4
        da = ' stroke-dasharray="5 4"' if dash else ""
        mk = "arro" if stp.get("async") else "arr"
        color = "#c53030" if stp.get("err") else "#2d3748"
        s.add(f'<line x1="{x1:.1f}" y1="{yy:.1f}" x2="{x2 + (-4 if x2 > x1 else 4):.1f}" y2="{yy:.1f}" stroke="{color}" stroke-width="1.3"{da} marker-end="url(#{mk})"/>')
        left, right = min(x1, x2), max(x1, x2)
        tw = max(len(t) for t in lines) * 10.5 * 0.53
        # keep labels inside the page: start at the left end, or end at the right end, or end at the page edge
        if left + 8 + tw <= width - 8:
            tx, anc = left + 8, "start"
        elif right - 8 - tw >= 8:
            tx, anc = right - 8, "end"
        else:
            tx, anc = width - 8, "end"
        for i, t in enumerate(lines):
            s.text(tx, y + 10 + i * 12.5, t, 10.5, anchor=anc, color="#c53030" if stp.get("err") else "#1a202c")
    s.save(name)


def e2e() -> None:
    parts = [("buy", "Buyer\nbrowser", "user"), ("mgr", "Manager\nbrowser", "user"), ("sup", "Supplier S1\nbrowser", "user"),
             ("edge", "Edge proxy\n+ nginx", "built"), ("api", "Express API\n(+ socket.io)", "built"), ("db", "MongoDB\n(replica set)", "store"), ("fs", "File store\n(+ AV scan)", "store"),
             ("wk", "Job worker", "built"), ("doc", "Document\nservice", "built"), ("mail", "SMTP relay", "future")]
    W = "#e6fffa"  # records-written note colour
    steps = [
        {"div": "1. Send the RFQ to five suppliers (RFQ already approved by the manager: bid list S1..S5, all Approved/Active)"},
        {"note": "Every browser call goes HTTPS -> edge proxy (TLS, WAF) -> nginx -> API; the API checks the token (Keycloak keys in production).", "over": ("buy", "edge")},
        {"m": ("buy", "api", "POST /rfqs/:id/send   (click 3 'Send', click 4 'Confirm')")},
        {"m": ("api", "db", "one transaction: recheck eligibility; rfqs: approved -> sent (conditional update)")},
        {"note": "writes: rfqs{status:sent, sentAt}; quotes x5 {invited}; jobs rfq.reminder (deadline-24h), rfq.close (deadline);\nnotifications x5 in-app + x5 e-mail outbox; auditLog rfq.sent (seq n, prevHash -> hash)", "over": ("api", "db"), "color": W},
        {"m": ("api", "buy", "200 Rfq{sent}; after commit: socket rfq.updated to internal + supplier:{S1..S5} rooms"), "ret": True},
        {"m": ("wk", "mail", "e-mail outbox job: invitation with a link only (no quote data)  [production]"), "async": True},
        {"div": "2. S1 uploads a filled cost breakdown workbook"},
        {"m": ("sup", "api", "POST /rfqs/:id/quote/versions (multipart .xlsx); supplierId taken from the token only")},
        {"m": ("api", "api", "guards: invited? RFQ sent and now < deadlineAt? not blocked? rate limit")},
        {"m": ("api", "fs", "stream bytes to {supplierId}/{fileId}, sha256 while streaming  [prod: quarantine, then clamd scan]")},
        {"m": ("api", "db", "one transaction")},
        {"note": "writes: files{sha256, size}; quoteVersions v1 {extraction: queued, review: pending}; quotes{submitted, latestVersionId};\njobs quote.extract (dedupeKey quote.extract:{versionId}); auditLog quote.version_submitted", "over": ("api", "db"), "color": W},
        {"m": ("api", "sup", "202 Accepted {status: queued}. On time is decided here; extraction cannot make it late."), "ret": True},
        {"div": "3. Background extraction; two missing fields flagged"},
        {"m": ("wk", "db", "claim job (findOneAndUpdate pending -> running, lockedUntil = now + 5 min)")},
        {"m": ("wk", "db", "quoteVersions extraction: queued -> processing; auditLog extraction.started; socket status to S1 + buyer")},
        {"m": ("wk", "doc", "POST /extract (file, expected_currency=EUR, part_numbers) timeout 60 s")},
        {"m": ("doc", "doc", "find sheet + header row, map columns (exact / alias / fuzzy),\nparse values, check total vs parts, currency vs RFQ")},
        {"m": ("doc", "wk", "200 {status ok, lines[].fields[] with confidence + reason, flags: MISSING_VALUE x2}"), "ret": True},
        {"m": ("wk", "db", "one transaction")},
        {"note": "writes: quoteVersions{result (kept forever), extraction: done, needsReview: true, pendingCount: 2, rawTotals};\nnotifications extraction.done to S1 users + buyer; auditLog extraction.done", "over": ("wk", "db"), "color": W},
        {"m": ("api", "sup", "socket quoteVersion.status {done, needsReview}: S1 sees 'received, under review' (no buyer notes)"), "async": True},
        {"div": "4. Buyer corrects the two fields, compares five quotes"},
        {"m": ("buy", "api", "GET /rfqs/:id/comparison (one aggregation: quotes + supplier names + latest versions)")},
        {"m": ("buy", "api", "PATCH /quote-versions/:id/fields x2 {action: correct, value, note} (edit in grid cell)")},
        {"note": "writes per edit: quoteVersions.corrections[] += {field, originalValue, value, by, at} (result untouched);\npendingCount 2 -> 1 -> 0; totals recomputed; auditLog quote.field_corrected", "over": ("api", "db"), "color": W},
        {"m": ("buy", "api", "POST /quote-versions/:id/confirm (422 REVIEW_INCOMPLETE if anything is unresolved)")},
        {"note": "writes: quoteVersions.review {confirmed, confirmedBy, confirmedAt}; auditLog quote.confirmed. Same for S2..S5.", "over": ("api", "db"), "color": W},
        {"m": ("wk", "db", "at deadlineAt: rfq.close job: rfqs sent -> closed, quotes without a version -> no_response, auditLog rfq.closed")},
        {"div": "5. Award recommendation for approval"},
        {"m": ("buy", "api", "POST /rfqs/:id/award {splits: [{S1, 60}, {S3, 40}], rationale}")},
        {"note": "checks: shares > 0, sum 100, each winner's latest version confirmed. writes: awards{pending, splits};\napprovals{kind: award, dueAt = +2 working days}; jobs approval.escalate(dueAt); rfqs closed -> award_pending;\nnotifications to managers; auditLog award.created + approval.requested", "over": ("api", "db"), "color": W},
        {"m": ("api", "mgr", "socket approval.updated + notification; manager approves in /approvals"), "async": True},
        {"note": "on approve: approvals approved; awards approved; rfqs awarded; quotes awarded/not_awarded; winners approved -> active;\nescalation job cancelled; auditLog approval.approved, award.approved, supplier.transition", "over": ("api", "db"), "color": W},
    ]
    sequence("sequence-e2e.svg", "B2. End-to-end: send to five suppliers -> upload -> extract (2 flags) -> correct -> compare -> award approval", parts, steps)


def failure_docs_down() -> None:
    parts = [("sup", "40 supplier\nbrowsers", "user"), ("buy", "Buyer\nbrowser", "user"), ("api", "Express API", "built"),
             ("db", "MongoDB", "store"), ("wk", "Job worker", "built"), ("doc", "Document\nservice", "built"), ("ops", "Monitoring\n+ on-call", "future")]
    E = "#fed7d7"
    steps = [
        {"div": "15:00 deadline day (deadline 18:00 plant time). Document service goes down (crash, bad deploy, host lost)"},
        {"m": ("wk", "doc", "POST /extract -> connection refused / 60 s timeout"), "err": True},
        {"m": ("wk", "db", "version back to queued, lastError 'document service unreachable', job runAt = now + backoff")},
        {"m": ("ops", "ops", "health probe fails 3x (30 s) -> alert 'docs down';\nqueue age alert after 10 min [production]")},
        {"note": "production: circuit breaker opens after 5 consecutive failures; worker pauses quote.extract claims instead of\nburning attempts; one probe request every 30 s. Part C: exponential backoff 2, 4, 8, 16, 32 min, 6 attempts (~62 min).", "over": ("wk", "doc")},
        {"div": "15:00-15:30: 40 suppliers upload. The upload path does not call the document service"},
        {"m": ("sup", "api", "POST /quote/versions x40 (each checked: invited, open, before deadline)")},
        {"m": ("api", "db", "files + quoteVersions{queued} + jobs quote.extract + audit, one transaction each")},
        {"m": ("api", "sup", "202 'Received 15:12, on time. Reading is delayed, no need to upload again.'"), "ret": True},
        {"note": "Suppliers see: status 'queued, waiting for document service', receipt time, file name and sha256.\nBuyer sees: 40 rows 'received, extraction pending' and a banner from /health (docs: false).", "over": ("sup", "api")},
        {"div": "15:30 service back (restart policy / orchestrator reschedules)"},
        {"m": ("ops", "doc", "container restarted, /health 200")},
        {"m": ("wk", "doc", "breaker half-open: 1 probe ok -> closed; drain 40 jobs, max 4 in parallel (oldest RFQ deadline first)")},
        {"m": ("doc", "wk", "results: xlsx ~0.1-1 s each, all 40 done within a few minutes"), "ret": True},
        {"m": ("wk", "db", "quoteVersions done/failed + notifications + audit extraction.done (normal path)")},
        {"m": ("api", "buy", "socket quoteVersion.status per version: grid fills live, flagged cells appear"), "async": True},
        {"div": "18:00 deadline"},
        {"m": ("wk", "db", "rfq.close runs on time: sent -> closed. Versions accepted before 18:00 stay valid even if still queued")},
        {"note": "Deadline is never moved by an outage of the document service: acceptance time is what counts.\nIf the outage outlived all attempts, versions show 'failed' and supplier or buyer press Retry (allowed after close,\nit is not a new submission). Buyer cannot confirm or award until extraction is done; that is a delay, not a data loss.", "over": ("sup", "doc"), "color": E},
    ]
    sequence("sequence-failure-docs.svg", "B2. Failure: document service down 30 minutes on the last afternoon, 40 suppliers uploading", parts, steps, col0=75)


def failure_deadline_upload() -> None:
    parts = [("sup", "Supplier on\nslow link", "user"), ("edge", "Edge proxy", "future"), ("api", "Express API", "built"), ("db", "MongoDB", "store"), ("wk", "Job worker", "built")]
    steps = [
        {"div": "Part C behaviour (built): on time = accepted before deadlineAt"},
        {"m": ("sup", "api", "17:58 starts a 25 MB upload (2 Mbps link, ~100 s)")},
        {"m": ("wk", "db", "18:00 rfq.close: sent -> closed")},
        {"m": ("api", "api", "18:00:40 upload finishes; guard re-run inside the transaction: now >= deadlineAt")},
        {"m": ("api", "sup", "409 RFQ_CLOSED; partial file deleted; nothing written"), "ret": True, "err": True},
        {"div": "Production design: resumable upload session, fair to slow links"},
        {"m": ("sup", "api", "17:58 POST /upload-sessions -> sessionId, startedAt=17:58 (audited)")},
        {"m": ("sup", "edge", "PATCH chunks (tus protocol, 5 MB chunks, resume after a dropped link)")},
        {"m": ("api", "db", "18:00:40 complete: accepted because startedAt < deadline and completed < deadline + 15 min grace")},
        {"note": "quoteVersions.submittedAt = 18:00:40, sessionStartedAt = 17:58, lateByGrace = true (shown to the buyer).\nGrace length is an RFQ setting the buyer sees; sessions opened after the deadline are refused.", "over": ("api", "db")},
    ]
    sequence("sequence-failure-deadline.svg", "Second failure: the deadline passes while a supplier is still uploading", parts, steps, col0=90)


# ----------------------------------------------------------------------------- pipelines
def flow(name, title, stages, note, style_of=None):
    w = 1000
    n = len(stages)
    bw = (w - 40 - (n - 1) * 22) / n
    s = Svg(w, 190)
    s.text(w / 2, 22, title, 15, "bold", "middle")
    for i, (t, lines, style) in enumerate(stages):
        x = 20 + i * (bw + 22)
        s.box(x, 40, bw, 110, t, lines, style, 11.5)
        if i:
            s.line([(x - 22, 95), (x - 2, 95)], None)
    s.text(20, 175, note, 11, color="#4a5568")
    s.save(name)


def pipelines() -> None:
    flow("pipeline-documents.svg", "Document pipeline: upload -> scan -> extract -> validate -> buyer confirms", [
        ("Receive", ["stream to quarantine", "sha256, size cap 30 MB", "type by magic bytes", "202 + version queued"], "built"),
        ("Scan", ["ClamAV INSTREAM", "macros flagged in .xlsm", "infected: block + notify", "clean: move to store"], "future"),
        ("Route", ["xlsx/xlsm: rule path", "text PDF: pdfplumber", "scanned PDF / image:", "OCR + VLM (GPU queue)"], "future"),
        ("Extract (xlsx)", ["zip-bomb + size limits", "header row search", "exact/alias/fuzzy map", "value parse + reasons"], "built"),
        ("Validate", ["missing, non-numeric", "total vs parts (tol.)", "currency vs RFQ", "part numbers"], "built"),
        ("Buyer confirms", ["flagged + low-conf.", "cells highlighted", "correct / accept", "originals kept"], "built"),
    ], "Blue = built in Part C. Orange dashed = production design. Every stage writes its status to quoteVersions.extraction and an audit entry.")
    flow("pipeline-3d.svg", "3D pipeline: 80 MB CAD export -> web-ready model (runs once per part revision, in the model worker)", [
        ("Ingest", ["GLB/glTF from PLM", "keep source in store", "stable node names =", "PLM occurrence ids"], "future"),
        ("Clean", ["dedup, weld, prune", "join by material", "instance repeats", "(bolts, fasteners)"], "future"),
        ("Simplify + LOD", ["meshopt simplify", "LOD0 <= 1.5 M tris", "LOD1 ~300 k", "preview ~50 k"], "future"),
        ("Compress", ["quantize + Meshopt", "(EXT_meshopt)", "KTX2 textures", "(ETC1S / UASTC)"], "future"),
        ("Publish", ["preview <= 2 MB,", "full <= 12 MB", "ETag, gzip, cache", "record size/tris"], "future"),
        ("View (built)", ["R3F, demand frames", "DPR cap 1.5", "pins in node-local", "coordinates"], "built"),
    ], "Part C ships a 0.4 MB generated model and an optimisation script; the full pipeline is the production design.")


if __name__ == "__main__":
    architecture(); data_model(); states(); e2e(); failure_docs_down(); failure_deadline_upload(); pipelines()
    print("written:", ", ".join(sorted(p.name for p in OUT.glob("*.svg"))))
