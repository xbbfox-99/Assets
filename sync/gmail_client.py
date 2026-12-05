"""Gmail CLI wrapper for fetching bank/brokerage statements across multiple accounts."""

from __future__ import annotations

import base64
import calendar
import datetime as dt
import json
import os
import re
import subprocess
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


@dataclass(frozen=True)
class StatementSource:
    key: str
    label: str
    account_env: str
    default_account: str
    query: str
    password_env: str
    expect_pdf: bool = True
    parse_html_body: bool = False
    target_items: tuple[str, ...] = ()


STATEMENT_SOURCES: tuple[StatementSource, ...] = (
    StatementSource(
        key="landbank_digital",
        label="土地銀行數位存款交易明細",
        account_env="GMAIL_ACCOUNT_1",
        default_account="",
        query="from:cpmail.landbank.com.tw subject:數位存款帳戶交易明細",
        password_env="LANDBANK_PDF_PASSWORD",
        expect_pdf=True,
        target_items=("土地銀行台幣",),
    ),
    StatementSource(
        key="landbank_statement",
        label="土地銀行電子交易對帳單",
        account_env="GMAIL_ACCOUNT_1",
        default_account="",
        query="from:cpmail.landbank.com.tw subject:電子交易對帳單",
        password_env="LANDBANK_PDF_PASSWORD",
        expect_pdf=True,
        target_items=("土地銀行台幣",),
    ),
    StatementSource(
        key="megabank",
        label="兆豐銀行電子對帳單",
        account_env="GMAIL_ACCOUNT_1",
        default_account="",
        query="from:emailer.megabank.com.tw subject:兆豐銀行對帳單",
        password_env="MEGABANK_PDF_PASSWORD",
        expect_pdf=True,
        target_items=("兆豐台幣", "兆豐貸款"),
    ),
    StatementSource(
        key="post",
        label="中華郵政網路/語音對帳單",
        account_env="GMAIL_ACCOUNT_2",
        default_account="",
        query="from:mail.post.gov.tw subject:網路/語音對帳單",
        password_env="POST_PDF_PASSWORD",
        expect_pdf=True,
        target_items=("郵局台幣", "郵局定存"),
    ),
    StatementSource(
        key="sinopac_bank",
        label="永豐銀行電子綜合對帳單",
        account_env="GMAIL_ACCOUNT_2",
        default_account="",
        query="from:newebill.banksinopac.com.tw subject:電子綜合對帳單",
        password_env="SINOPAC_PDF_PASSWORD",
        expect_pdf=True,
        target_items=("永豐台幣",),
    ),
    StatementSource(
        key="sinopac_card",
        label="永豐銀行信用卡電子帳單",
        account_env="GMAIL_ACCOUNT_2",
        default_account="",
        query="from:newebill.banksinopac.com.tw subject:永豐銀行信用卡",
        password_env="SINOPAC_PDF_PASSWORD",
        expect_pdf=True,
        target_items=("永豐卡費",),
    ),
    StatementSource(
        key="taishin_card",
        label="台新銀行信用卡電子帳單",
        account_env="GMAIL_ACCOUNT_2",
        default_account="",
        query="from:bhurecv.taishinbank.com.tw subject:台新信用卡電子帳單",
        password_env="TAISHIN_PDF_PASSWORD",
        expect_pdf=True,
        target_items=("台新卡費",),
    ),
    StatementSource(
        key="taishin_bank",
        label="台新銀行綜合對帳單",
        account_env="GMAIL_ACCOUNT_2",
        default_account="",
        query="from:taishinbank.com.tw subject:綜合對帳單",
        password_env="TAISHIN_PDF_PASSWORD",
        expect_pdf=True,
        target_items=("台新台幣", "台新外幣"),
    ),
    StatementSource(
        key="cathay_card",
        label="國泰世華銀行信用卡電子帳單",
        account_env="GMAIL_ACCOUNT_2",
        default_account="",
        query="from:pxbillrc01.cathaybk.com.tw subject:國泰世華銀行信用卡",
        password_env="CATHAY_PDF_PASSWORD",
        expect_pdf=False,
        parse_html_body=True,
        target_items=("國泰卡費",),
    ),
    StatementSource(
        key="cathaysec_foreign",
        label="國泰綜合證券外國有價證券對帳單",
        account_env="GMAIL_ACCOUNT_2",
        default_account="",
        query="from:ebill1.cathaysec.com.tw subject:外國有價證券對帳單",
        password_env="CATHAYSEC_PDF_PASSWORD",
        expect_pdf=True,
        target_items=("GOOGL",),
    ),
    StatementSource(
        key="cathaysec_tw",
        label="國泰綜合證券台股月對帳單",
        account_env="GMAIL_ACCOUNT_2",
        default_account="",
        query="from:ebill1.cathaysec.com.tw subject:國泰綜合證券月對帳單",
        password_env="CATHAYSEC_PDF_PASSWORD",
        expect_pdf=False,
        target_items=("凱基台灣TOP50", "中鴻", "台達電", "聯發科"),
    ),
)


@dataclass
class FetchedStatement:
    source: StatementSource
    account: str
    message_id: str
    subject: str
    date_header: str
    pdf_paths: list[Path] = field(default_factory=list)
    html_body: str = ""


def compute_billing_window(month_str: str) -> tuple[str, str]:
    """Compute Gmail after/before window: prev month 17th through target month 16th.

    Gmail's `before:` is exclusive, so `before:YYYY/MM/17` includes the full 16th.
    """
    year, month = map(int, month_str.split("-"))
    if month == 1:
        prev_year, prev_month = year - 1, 12
    else:
        prev_year, prev_month = year, month - 1

    after_date = dt.date(prev_year, prev_month, 17)
    last_day = calendar.monthrange(year, month)[1]
    before_day = min(17, last_day)
    before_date = dt.date(year, month, before_day)
    return after_date.strftime("%Y/%m/%d"), before_date.strftime("%Y/%m/%d")


def _run_gmail(account: str, args: list[str], retries: int = 3) -> str:
    env = os.environ.copy()
    env["AGY_ACCOUNT"] = account
    cmd = ["gmail", *args]
    last_err = ""
    for attempt in range(retries):
        proc = subprocess.run(
            cmd,
            env=env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            shell=(os.name == "nt"),
            timeout=60,
        )
        if proc.returncode == 0:
            time.sleep(0.4)
            return proc.stdout
        last_err = proc.stderr.strip() or proc.stdout.strip()
        if "RATE_LIMIT_EXCEEDED" in last_err or "rateLimitExceeded" in last_err:
            wait_sec = 5 * (attempt + 1)
            print(f"    [RATE LIMIT] Waiting {wait_sec}s before retry ({attempt + 1}/{retries})...")
            time.sleep(wait_sec)
            continue
        break
    raise RuntimeError(f"gmail CLI failed for {account} ({' '.join(args)}): {last_err}")


def _walk_parts(part: dict[str, Any], out_pdfs: list[tuple[str, str]], out_html: list[str]) -> None:
    mime = (part.get("mimeType") or "").lower()
    filename = part.get("filename") or ""
    body = part.get("body") or {}

    if filename.lower().endswith(".pdf") and body.get("attachmentId"):
        out_pdfs.append((filename, body["attachmentId"]))
    elif mime == "text/html" and body.get("data"):
        raw = body["data"]
        padding = "=" * (-len(raw) % 4)
        try:
            decoded = base64.urlsafe_b64decode(raw + padding).decode("utf-8", errors="replace")
            out_html.append(decoded)
        except Exception:
            pass

    for child in part.get("parts") or []:
        _walk_parts(child, out_pdfs, out_html)


def _extract_header(headers: list[dict[str, str]], name: str) -> str:
    target = name.lower()
    for h in headers:
        if (h.get("name") or "").lower() == target:
            return h.get("value") or ""
    return ""


def _safe_filename(text: str) -> str:
    return re.sub(r'[\\/:*?"<>|\s]+', "_", text).strip("_")[:80]


def fetch_statements_for_month(
    month_str: str,
    download_dir: Path,
    *,
    after_override: str | None = None,
    before_override: str | None = None,
    only_sources: set[str] | None = None,
    only_account: str | None = None,
) -> list[FetchedStatement]:
    """Fetch matching statement emails and download PDF attachments for all configured sources."""
    after_str, before_str = compute_billing_window(month_str)
    if after_override:
        after_str = after_override
    if before_override:
        before_str = before_override

    target_dir = download_dir / month_str
    target_dir.mkdir(parents=True, exist_ok=True)

    results: list[FetchedStatement] = []

    for src in STATEMENT_SOURCES:
        if only_sources and src.key not in only_sources:
            continue

        account = os.getenv(src.account_env, "").strip() or src.default_account
        if only_account and account.lower() != only_account.strip().lower():
            continue
        full_query = f"{src.query} after:{after_str} before:{before_str}"
        print(f"  [Gmail] Searching {src.label} ({account}) ...")

        try:
            raw_json = _run_gmail(account, ["readonly", "search", full_query, "--max", "5", "--json"])
            search_data = json.loads(raw_json) if raw_json.strip() else []
        except Exception as exc:
            print(f"    [WARN] Search failed for {src.key}: {exc}")
            continue

        messages: list[dict[str, Any]]
        if isinstance(search_data, list):
            messages = search_data
        elif isinstance(search_data, dict):
            messages = search_data.get("messages") or []
        else:
            messages = []

        if not messages:
            print(f"    -> No statement found in window ({after_str} ~ {before_str})")
            continue

        # Take the most recent matching message for this source in the billing window
        msg_id = messages[0].get("id") or messages[0].get("ID")
        if not msg_id:
            continue

        try:
            msg_json = _run_gmail(account, ["readonly", "get", msg_id, "--json"])
            msg_obj = json.loads(msg_json)
        except Exception as exc:
            print(f"    [WARN] Failed to load message {msg_id}: {exc}")
            continue

        payload = msg_obj.get("payload") or {}
        headers = payload.get("headers") or []
        subject = _extract_header(headers, "Subject")
        date_header = _extract_header(headers, "Date")

        pdfs: list[tuple[str, str]] = []
        html_chunks: list[str] = []
        _walk_parts(payload, pdfs, html_chunks)

        saved_pdfs: list[Path] = []
        for idx, (orig_name, att_id) in enumerate(pdfs):
            # Skip payment slips (繳款聯) when main statement PDF is also present
            if "繳款聯" in orig_name or "paymentslip" in orig_name.lower():
                continue
            out_name = f"{src.key}__{msg_id}__{idx}_{_safe_filename(orig_name)}"
            if not out_name.lower().endswith(".pdf"):
                out_name += ".pdf"
            out_path = target_dir / out_name
            if not out_path.exists():
                try:
                    _run_gmail(
                        account,
                        ["readonly", "download-attachment", msg_id, att_id, str(out_path)],
                    )
                except Exception as exc:
                    print(f"    [WARN] Failed to download attachment {orig_name}: {exc}")
                    continue
            saved_pdfs.append(out_path)

        html_body = "\n".join(html_chunks)
        if src.parse_html_body and html_body:
            html_path = target_dir / f"{src.key}__{msg_id}.html"
            html_path.write_text(html_body, encoding="utf-8")

        print(f"    -> Found: {subject} ({date_header}) | PDFs: {len(saved_pdfs)}")
        results.append(
            FetchedStatement(
                source=src,
                account=account,
                message_id=msg_id,
                subject=subject,
                date_header=date_header,
                pdf_paths=saved_pdfs,
                html_body=html_body,
            )
        )

    return results
