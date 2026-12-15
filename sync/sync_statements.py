"""WabiBalance Monthly Statement Auto-Sync (16th of every month).

Usage:
  python sync/sync_statements.py                      # Fetch prev-17 ~ curr-16, decrypt locally, push draft to Firestore
  python sync/sync_statements.py --month 2026-12      # Sync a specific billing month
  python sync/sync_statements.py --dry-run            # Fetch + parse + save local JSON, skip Firestore write
  python sync/sync_statements.py --download-only      # Download PDFs only (no password required)
  python sync/sync_statements.py --local-only         # Re-parse already-downloaded PDFs in sync/downloads/YYYY-MM/
  python sync/sync_statements.py --inspect <pdf_path> # Print redacted PDF text to verify/calibrate parser rules
"""

from __future__ import annotations

import argparse
import base64
import datetime as dt
import hashlib
import hmac
import json
import os
import shutil
import subprocess
import sys
import time
from dataclasses import asdict
from pathlib import Path
from typing import Any

import requests
from dotenv import load_dotenv

SYNC_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SYNC_DIR))

from gmail_client import (  # noqa: E402
    STATEMENT_SOURCES,
    FetchedStatement,
    compute_billing_window,
    fetch_statements_for_month,
)
from pdf_parsers import (  # noqa: E402
    ParsedField,
    ParseReport,
    extract_pdf_text,
    get_password_candidates,
    parse_statement,
    redact_text_for_inspection,
)

DOWNLOADS_DIR = SYNC_DIR / "downloads"
OUTPUT_DIR = SYNC_DIR / "output"
STATE_PATH = SYNC_DIR / "state.json"


def _load_env() -> None:
    env_path = SYNC_DIR / ".env"
    if env_path.exists():
        load_dotenv(env_path)
    else:
        print(f"[INFO] {env_path} not found yet. Copy sync/.env.example to sync/.env and fill in passwords.")


def _fetch_bitopro_btc() -> ParsedField | None:
    """Optional read-only BitoPro API balance lookup for BTC."""
    api_key = os.getenv("BITOPRO_API_KEY", "").strip()
    api_secret = os.getenv("BITOPRO_API_SECRET", "").strip()
    email = os.getenv("BITOPRO_EMAIL", "").strip()
    if not (api_key and api_secret and email):
        return None
    try:
        nonce = int(time.time() * 1000)
        payload_obj = {"identity": email, "nonce": nonce}
        payload_b64 = base64.urlsafe_b64encode(json.dumps(payload_obj).encode("utf-8")).decode("utf-8")
        signature = hmac.new(api_secret.encode("utf-8"), payload_b64.encode("utf-8"), hashlib.sha384).hexdigest()
        resp = requests.get(
            "https://api.bitopro.com/v3/accounts/balance",
            headers={
                "X-BITOPRO-APIKEY": api_key,
                "X-BITOPRO-PAYLOAD": payload_b64,
                "X-BITOPRO-SIGNATURE": signature,
            },
            timeout=15,
        )
        resp.raise_for_status()
        for entry in resp.json().get("data", []):
            if str(entry.get("currency", "")).upper() == "BTC":
                amt = float(entry.get("amount", 0))
                if amt > 0:
                    return ParsedField(
                        item_name="BTC",
                        bank="股票與投資",
                        item_type="investment",
                        shares=amt,
                        currency="USD",
                        source_label="BitoPro Read-Only API",
                        statement_date=dt.date.today().isoformat(),
                        raw_match=f"BTC amount={amt}",
                    )
    except Exception as exc:
        print(f"  [WARN] BitoPro API lookup skipped: {exc}")
    return None


def _load_local_downloads(month_str: str) -> list[FetchedStatement]:
    """Build FetchedStatement objects from already-downloaded files in sync/downloads/YYYY-MM/."""
    target_dir = DOWNLOADS_DIR / month_str
    if not target_dir.exists():
        return []
    src_map = {s.key: s for s in STATEMENT_SOURCES}
    grouped_pdfs: dict[str, list[Path]] = {}
    grouped_html: dict[str, str] = {}

    for f in sorted(target_dir.iterdir()):
        if "__" not in f.name:
            continue
        key = f.name.split("__", 1)[0]
        if key not in src_map:
            continue
        if f.suffix.lower() == ".pdf":
            grouped_pdfs.setdefault(key, []).append(f)
        elif f.suffix.lower() == ".html":
            grouped_html[key] = f.read_text(encoding="utf-8", errors="replace")

    fetched: list[FetchedStatement] = []
    for key in sorted(set(grouped_pdfs) | set(grouped_html)):
        src = src_map[key]
        fetched.append(
            FetchedStatement(
                source=src,
                account=os.getenv(src.account_env, "").strip() or src.default_account,
                message_id="local",
                subject=f"[Local] {src.label}",
                date_header=month_str,
                pdf_paths=grouped_pdfs.get(key, []),
                html_body=grouped_html.get(key, ""),
            )
        )
    return fetched


def _inspect_pdf(pdf_path_str: str, password_env: str) -> int:
    pdf_path = Path(pdf_path_str)
    if not pdf_path.exists():
        print(f"[ERROR] File not found: {pdf_path}")
        return 1
    passwords = get_password_candidates(password_env)
    text, status = extract_pdf_text(pdf_path, passwords)
    if status != "ok" or text is None:
        print(f"[ERROR] Could not decrypt {pdf_path.name}: {status}")
        return 1
    print(f"=== Redacted Text Preview: {pdf_path.name} ===")
    print(redact_text_for_inspection(text)[:6000])
    return 0


def _default_taipei_month() -> str:
    return dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).strftime("%Y-%m")


def main() -> int:
    parser = argparse.ArgumentParser(description="WabiBalance Gmail Bank Statement Auto-Sync")
    parser.add_argument(
        "--month",
        default=_default_taipei_month(),
        help="Target sync month in YYYY-MM (window: prev month 17th ~ target month 16th)",
    )
    parser.add_argument("--dry-run", action="store_true", help="Parse and write local JSON only; skip Firestore write")
    parser.add_argument("--download-only", action="store_true", help="Only download PDFs/HTML from Gmail")
    parser.add_argument("--local-only", action="store_true", help="Skip Gmail; re-parse files in sync/downloads/YYYY-MM")
    parser.add_argument(
        "--backend",
        choices=("auto", "imap", "cli"),
        default="auto",
        help="Gmail fetch backend: imap (cloud App Password), cli (local Antigravity CLI), or auto",
    )
    parser.add_argument("--commit", action="store_true", help="Also commit merged snapshot directly to Firestore")
    parser.add_argument("--date", help="Override commit date (YYYY-MM-DD) when using --commit")
    parser.add_argument("--after", help="Override Gmail after:YYYY/MM/DD")
    parser.add_argument("--before", help="Override Gmail before:YYYY/MM/DD")
    parser.add_argument(
        "--account",
        help="Only fetch statements belonging to this Gmail account (matches AGY_ACCOUNT)",
    )
    parser.add_argument("--inspect", help="Decrypt and print redacted text of a single local PDF for debugging")
    parser.add_argument(
        "--password-env",
        default="DEFAULT_PDF_PASSWORD",
        help="Env var name to try first when using --inspect (e.g. TAISHIN_PDF_PASSWORD)",
    )
    args = parser.parse_args()

    _load_env()

    if args.inspect:
        return _inspect_pdf(args.inspect, args.password_env)

    month_str: str = args.month
    after_str, before_str = compute_billing_window(month_str)
    if args.after:
        after_str = args.after
    if args.before:
        before_str = args.before

    print(f"=== WabiBalance Monthly Statement Sync ({month_str}) ===")
    print(f"Window: {after_str} ~ {before_str} (exclusive end)")

    if args.local_only:
        fetched = _load_local_downloads(month_str)
        print(f"Loaded {len(fetched)} local source(s) from {DOWNLOADS_DIR / month_str}")
    else:
        fetched = fetch_statements_for_month(
            month_str,
            DOWNLOADS_DIR,
            after_override=args.after,
            before_override=args.before,
            only_account=args.account,
            backend=args.backend,
        )

    if args.download_only:
        print(f"\n[DONE] Downloaded statements to {DOWNLOADS_DIR / month_str}")
        return 0

    reports: list[ParseReport] = []
    parsed_by_item: dict[str, ParsedField] = {}

    for item in fetched:
        rep = parse_statement(
            source_key=item.source.key,
            source_label=item.source.label,
            password_env=item.source.password_env,
            date_header=item.date_header,
            pdf_paths=item.pdf_paths,
            html_body=item.html_body,
        )
        reports.append(rep)
        print(f"  [Parse] {rep.source_label}: {rep.status} ({len(rep.fields)} field(s))")
        for f in rep.fields:
            # Prefer digital statement over general e-statement if both exist, or keep newest
            if f.item_name not in parsed_by_item or item.source.key == "landbank_digital":
                parsed_by_item[f.item_name] = f

    btc_field = _fetch_bitopro_btc()
    if btc_field:
        parsed_by_item[btc_field.item_name] = btc_field
        print("  [API] BitoPro BTC balance fetched")

    # Build draft payload compatible with WabiBalance frontend (users/{uid}/settings/autoSyncDraft)
    now_iso = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat()
    target_date = f"{month_str}-16"

    draft_items: dict[str, dict[str, Any]] = {}
    for name, f in parsed_by_item.items():
        draft_items[name] = {
            "name": f.item_name,
            "bank": f.bank,
            "type": f.item_type,
            "amount": f.amount,
            "shares": f.shares,
            "avgCost": f.avg_cost,
            "marketPrice": f.market_price,
            "currency": f.currency,
            "status": "synced",
            "source": f.source_label,
            "statementDate": f.statement_date,
            "confidence": f.confidence,
        }

    draft_payload: dict[str, Any] = {
        "month": month_str,
        "targetDate": target_date,
        "windowStart": after_str,
        "windowEnd": before_str,
        "syncedAt": now_iso,
        "status": "pending_review",
        "items": draft_items,
        "reports": [
            {
                "sourceKey": r.source_key,
                "sourceLabel": r.source_label,
                "status": r.status,
                "message": r.message,
                "statementDate": r.statement_date,
                "matchedItems": [f.item_name for f in r.fields],
            }
            for r in reports
        ],
        "summary": {
            "syncedCount": len(draft_items),
            "needsAttentionCount": sum(1 for r in reports if r.status not in ("ok", "no_pdf")),
        },
    }

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    local_out = OUTPUT_DIR / f"{month_str}-draft.json"
    local_out.write_text(json.dumps(draft_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\nSaved draft report -> {local_out.name} (synced={len(draft_items)})")

    if args.dry_run:
        print("[DRY RUN] Skipping Firestore write.")
        return 0

    # Push draft to Firebase Firestore via official Firebase JS SDK helper
    node_env = os.getenv("NODE_BIN", "").strip()
    node_exe = Path(node_env) if node_env else Path(shutil.which("node") or "")
    if not str(node_exe) or not node_exe.is_file():
        print("[ERROR] Node.js binary not found for Firestore push.")
        return 1

    push_script = SYNC_DIR / "push_draft_to_firestore.mjs"
    push_cmd = [str(node_exe), str(push_script), str(local_out)]
    if args.commit:
        push_cmd.append("--commit")
    if args.date:
        push_cmd.extend(["--date", args.date])

    proc = subprocess.run(
        push_cmd,
        cwd=str(SYNC_DIR.parent),
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    return proc.returncode


if __name__ == "__main__":
    raise SystemExit(main())
