"""Gmail client (IMAP SSL for cloud GitHub Actions + optional Antigravity CLI fallback)
for fetching Taiwan bank/brokerage statements across multiple accounts.
"""

from __future__ import annotations

import base64
import calendar
import datetime as dt
import email
from email.header import decode_header
from email.utils import parsedate_to_datetime
import imaplib
import json
import os
import re
import subprocess
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

TAIPEI_TZ = dt.timezone(dt.timedelta(hours=8))
_IMAP_MONTHS = ("", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


@dataclass(frozen=True)
class StatementSource:
    key: str
    label: str
    account_env: str
    app_password_env: str
    default_account: str
    from_domain: str
    subject_keyword: str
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
        app_password_env="GMAIL_APP_PASSWORD_1",
        default_account="",
        from_domain="cpmail.landbank.com.tw",
        subject_keyword="數位存款帳戶交易明細",
        query="from:cpmail.landbank.com.tw subject:數位存款帳戶交易明細",
        password_env="LANDBANK_PDF_PASSWORD",
        expect_pdf=True,
        target_items=("土地銀行台幣",),
    ),
    StatementSource(
        key="landbank_statement",
        label="土地銀行電子交易對帳單",
        account_env="GMAIL_ACCOUNT_1",
        app_password_env="GMAIL_APP_PASSWORD_1",
        default_account="",
        from_domain="cpmail.landbank.com.tw",
        subject_keyword="電子交易對帳單",
        query="from:cpmail.landbank.com.tw subject:電子交易對帳單",
        password_env="LANDBANK_PDF_PASSWORD",
        expect_pdf=True,
        target_items=("土地銀行台幣",),
    ),
    StatementSource(
        key="megabank",
        label="兆豐銀行電子對帳單",
        account_env="GMAIL_ACCOUNT_1",
        app_password_env="GMAIL_APP_PASSWORD_1",
        default_account="",
        from_domain="emailer.megabank.com.tw",
        subject_keyword="兆豐銀行對帳單",
        query="from:emailer.megabank.com.tw subject:兆豐銀行對帳單",
        password_env="MEGABANK_PDF_PASSWORD",
        expect_pdf=True,
        target_items=("兆豐台幣", "兆豐貸款"),
    ),
    StatementSource(
        key="post",
        label="中華郵政網路/語音對帳單",
        account_env="GMAIL_ACCOUNT_2",
        app_password_env="GMAIL_APP_PASSWORD_2",
        default_account="",
        from_domain="mail.post.gov.tw",
        subject_keyword="網路/語音對帳單",
        query="from:mail.post.gov.tw subject:網路/語音對帳單",
        password_env="POST_PDF_PASSWORD",
        expect_pdf=True,
        target_items=("郵局台幣", "郵局定存"),
    ),
    StatementSource(
        key="sinopac_bank",
        label="永豐銀行電子綜合對帳單",
        account_env="GMAIL_ACCOUNT_2",
        app_password_env="GMAIL_APP_PASSWORD_2",
        default_account="",
        from_domain="newebill.banksinopac.com.tw",
        subject_keyword="電子綜合對帳單",
        query="from:newebill.banksinopac.com.tw subject:電子綜合對帳單",
        password_env="SINOPAC_PDF_PASSWORD",
        expect_pdf=True,
        target_items=("永豐台幣",),
    ),
    StatementSource(
        key="sinopac_card",
        label="永豐銀行信用卡電子帳單",
        account_env="GMAIL_ACCOUNT_2",
        app_password_env="GMAIL_APP_PASSWORD_2",
        default_account="",
        from_domain="newebill.banksinopac.com.tw",
        subject_keyword="永豐銀行信用卡",
        query="from:newebill.banksinopac.com.tw subject:永豐銀行信用卡",
        password_env="SINOPAC_PDF_PASSWORD",
        expect_pdf=True,
        target_items=("永豐卡費",),
    ),
    StatementSource(
        key="taishin_card",
        label="台新銀行信用卡電子帳單",
        account_env="GMAIL_ACCOUNT_2",
        app_password_env="GMAIL_APP_PASSWORD_2",
        default_account="",
        from_domain="bhurecv.taishinbank.com.tw",
        subject_keyword="台新信用卡電子帳單",
        query="from:bhurecv.taishinbank.com.tw subject:台新信用卡電子帳單",
        password_env="TAISHIN_PDF_PASSWORD",
        expect_pdf=True,
        target_items=("台新卡費",),
    ),
    StatementSource(
        key="taishin_bank",
        label="台新銀行綜合對帳單",
        account_env="GMAIL_ACCOUNT_2",
        app_password_env="GMAIL_APP_PASSWORD_2",
        default_account="",
        from_domain="taishinbank.com.tw",
        subject_keyword="綜合對帳單",
        query="from:taishinbank.com.tw subject:綜合對帳單",
        password_env="TAISHIN_PDF_PASSWORD",
        expect_pdf=True,
        target_items=("台新台幣", "台新外幣"),
    ),
    StatementSource(
        key="cathay_card",
        label="國泰世華銀行信用卡電子帳單",
        account_env="GMAIL_ACCOUNT_2",
        app_password_env="GMAIL_APP_PASSWORD_2",
        default_account="",
        from_domain="pxbillrc01.cathaybk.com.tw",
        subject_keyword="國泰世華銀行信用卡",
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
        app_password_env="GMAIL_APP_PASSWORD_2",
        default_account="",
        from_domain="ebill1.cathaysec.com.tw",
        subject_keyword="外國有價證券對帳單",
        query="from:ebill1.cathaysec.com.tw subject:外國有價證券對帳單",
        password_env="CATHAYSEC_PDF_PASSWORD",
        expect_pdf=True,
        target_items=("GOOGL",),
    ),
    StatementSource(
        key="cathaysec_tw",
        label="國泰綜合證券台股月對帳單",
        account_env="GMAIL_ACCOUNT_2",
        app_password_env="GMAIL_APP_PASSWORD_2",
        default_account="",
        from_domain="ebill1.cathaysec.com.tw",
        subject_keyword="國泰綜合證券月對帳單",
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


def _mask_account(account: str) -> str:
    if "@" not in account:
        return "***"
    local, domain = account.split("@", 1)
    prefix = local[:2] if len(local) >= 2 else local[:1]
    return f"{prefix}***@{domain}"


def _format_imap_date(d: dt.date) -> str:
    return f"{d.day:02d}-{_IMAP_MONTHS[d.month]}-{d.year}"


def _parse_slash_date(s: str) -> dt.date:
    y, m, d = map(int, s.replace("-", "/").split("/"))
    return dt.date(y, m, d)


def _decode_mime_str(raw: str | None) -> str:
    if not raw:
        return ""
    parts: list[str] = []
    for chunk, charset in decode_header(raw):
        if isinstance(chunk, bytes):
            enc = charset or "utf-8"
            try:
                parts.append(chunk.decode(enc, errors="replace"))
            except LookupError:
                parts.append(chunk.decode("utf-8", errors="replace"))
        else:
            parts.append(str(chunk))
    return "".join(parts)


def _decode_bytes(payload: bytes, charset: str | None) -> str:
    candidates = [charset, "utf-8", "cp950", "big5", "latin-1"]
    for enc in candidates:
        if not enc:
            continue
        try:
            return payload.decode(enc)
        except (UnicodeDecodeError, LookupError):
            continue
    return payload.decode("utf-8", errors="replace")


def _safe_filename(text: str) -> str:
    return re.sub(r'[\\/:*?"<>|\s]+', "_", text).strip("_")[:80]


def _select_all_mail_or_inbox(imap: imaplib.IMAP4_SSL) -> str:
    """Select Gmail's All Mail folder (language-independent via RFC 6154 \\All), fallback to INBOX."""
    try:
        typ, mailboxes = imap.list()
        if typ == "OK" and mailboxes:
            for raw_entry in mailboxes:
                line = raw_entry.decode("utf-8", errors="replace") if isinstance(raw_entry, bytes) else str(raw_entry)
                if "\\All" in line:
                    m = re.search(r'"/"\s+("?[^"\r\n]+"?)\s*$', line)
                    if m:
                        mb = m.group(1)
                        sel_typ, _ = imap.select(mb, readonly=True)
                        if sel_typ == "OK":
                            return mb
    except Exception:
        pass
    imap.select("INBOX", readonly=True)
    return "INBOX"


def _fetch_via_imap(
    sources: list[StatementSource],
    after_str: str,
    before_str: str,
    target_dir: Path,
) -> list[FetchedStatement]:
    """Fetch matching bank statements over Gmail IMAP SSL using App Passwords."""
    after_date = _parse_slash_date(after_str)
    before_date = _parse_slash_date(before_str)
    # Add 1-day buffer on IMAP date search to avoid timezone boundary misses;
    # exact Taiwan-time window filtering is performed on each message's Date header.
    imap_since = _format_imap_date(after_date - dt.timedelta(days=1))
    imap_before = _format_imap_date(before_date + dt.timedelta(days=1))

    # Group sources by account so we open only 1 IMAP connection per Gmail account
    by_account: dict[tuple[str, str], list[StatementSource]] = {}
    for src in sources:
        account = os.getenv(src.account_env, "").strip() or src.default_account
        app_pw = re.sub(r"\s+", "", os.getenv(src.app_password_env, "").strip())
        if not account or not app_pw:
            print(f"  [SKIP] {src.label}: missing {src.account_env} or {src.app_password_env}")
            continue
        by_account.setdefault((account, app_pw), []).append(src)

    results: list[FetchedStatement] = []

    for (account, app_pw), acct_sources in by_account.items():
        masked = _mask_account(account)
        imap: imaplib.IMAP4_SSL | None = None
        try:
            print(f"  [IMAP] Connecting to Gmail ({masked}) ...")
            imap = imaplib.IMAP4_SSL("imap.gmail.com", 993, timeout=30)
            imap.login(account, app_pw)
            _select_all_mail_or_inbox(imap)
        except Exception as exc:
            print(f"    [ERROR] IMAP login failed for {masked}: {exc}")
            if imap:
                try:
                    imap.logout()
                except Exception:
                    pass
            continue

        try:
            for src in acct_sources:
                print(f"  [IMAP] Searching {src.label} ({masked}) ...")
                try:
                    typ, data = imap.uid(
                        "SEARCH",
                        None,
                        "FROM",
                        f'"{src.from_domain}"',
                        "SINCE",
                        imap_since,
                        "BEFORE",
                        imap_before,
                    )
                except Exception as exc:
                    print(f"    [WARN] Search failed for {src.key}: {exc}")
                    continue

                if typ != "OK" or not data or not data[0]:
                    print(f"    -> No statement found in window ({after_str} ~ {before_str})")
                    continue

                uids = data[0].split()
                matched_candidates: list[tuple[float, bytes, str, str]] = []

                for uid in reversed(uids):
                    try:
                        htyp, hdata = imap.uid("FETCH", uid, "(BODY.PEEK[HEADER.FIELDS (SUBJECT DATE FROM)])")
                        if htyp != "OK" or not hdata or not isinstance(hdata[0], tuple):
                            continue
                        hdr_msg = email.message_from_bytes(hdata[0][1])
                        subject = _decode_mime_str(hdr_msg.get("Subject", ""))
                        date_header = _decode_mime_str(hdr_msg.get("Date", ""))
                        if src.subject_keyword.lower() not in subject.lower():
                            continue

                        msg_ts = 0.0
                        if date_header:
                            try:
                                parsed_dt = parsedate_to_datetime(date_header)
                                if parsed_dt.tzinfo is None:
                                    parsed_dt = parsed_dt.replace(tzinfo=TAIPEI_TZ)
                                msg_date_tpe = parsed_dt.astimezone(TAIPEI_TZ).date()
                                if not (after_date <= msg_date_tpe < before_date):
                                    continue
                                msg_ts = parsed_dt.timestamp()
                            except Exception:
                                pass

                        matched_candidates.append((msg_ts, uid, subject, date_header))
                    except Exception:
                        continue

                if not matched_candidates:
                    print(f"    -> No matching subject found in window ({after_str} ~ {before_str})")
                    continue

                matched_candidates.sort(key=lambda x: x[0], reverse=True)
                _, best_uid, subject, date_header = matched_candidates[0]
                uid_str = best_uid.decode("ascii", errors="replace")

                try:
                    mtyp, mdata = imap.uid("FETCH", best_uid, "(BODY.PEEK[])")
                    if mtyp != "OK" or not mdata or not isinstance(mdata[0], tuple):
                        print(f"    [WARN] Could not fetch message body for {src.key}")
                        continue
                    msg = email.message_from_bytes(mdata[0][1])
                except Exception as exc:
                    print(f"    [WARN] Failed to load message for {src.key}: {exc}")
                    continue

                saved_pdfs: list[Path] = []
                html_chunks: list[str] = []
                pdf_idx = 0

                for part in msg.walk():
                    if part.get_content_maintype() == "multipart":
                        continue
                    orig_name = _decode_mime_str(part.get_filename())
                    ctype = (part.get_content_type() or "").lower()
                    disp = (part.get("Content-Disposition") or "").lower()

                    is_pdf = orig_name.lower().endswith(".pdf") or ctype == "application/pdf"
                    if is_pdf:
                        if "繳款聯" in orig_name or "paymentslip" in orig_name.lower():
                            continue
                        payload_bytes = part.get_payload(decode=True)
                        if not payload_bytes:
                            continue
                        safe_orig = _safe_filename(orig_name or f"statement_{pdf_idx}.pdf")
                        out_name = f"{src.key}__{uid_str}__{pdf_idx}_{safe_orig}"
                        if not out_name.lower().endswith(".pdf"):
                            out_name += ".pdf"
                        out_path = target_dir / out_name
                        out_path.write_bytes(payload_bytes)
                        saved_pdfs.append(out_path)
                        pdf_idx += 1
                    elif ctype == "text/html" and "attachment" not in disp:
                        payload_bytes = part.get_payload(decode=True)
                        if payload_bytes:
                            html_chunks.append(_decode_bytes(payload_bytes, part.get_content_charset()))

                html_body = "\n".join(html_chunks)
                if src.parse_html_body and html_body:
                    html_path = target_dir / f"{src.key}__{uid_str}.html"
                    html_path.write_text(html_body, encoding="utf-8")

                date_summary = date_header[:25] if date_header else "unknown-date"
                print(f"    -> Found ({date_summary}) | PDFs: {len(saved_pdfs)}")
                results.append(
                    FetchedStatement(
                        source=src,
                        account=masked,
                        message_id=uid_str,
                        subject=src.label,
                        date_header=date_header,
                        pdf_paths=saved_pdfs,
                        html_body=html_body,
                    )
                )
        finally:
            try:
                imap.logout()
            except Exception:
                pass

    return results


# ---------------------------------------------------------------------------
# Optional Antigravity Gmail CLI backend (legacy local fallback)
# ---------------------------------------------------------------------------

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
    raise RuntimeError(f"gmail CLI failed ({' '.join(args)}): {last_err}")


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


def _fetch_via_cli(
    sources: list[StatementSource],
    after_str: str,
    before_str: str,
    target_dir: Path,
) -> list[FetchedStatement]:
    results: list[FetchedStatement] = []

    for src in sources:
        account = os.getenv(src.account_env, "").strip() or src.default_account
        if not account:
            print(f"  [SKIP] {src.label}: missing {src.account_env}")
            continue
        masked = _mask_account(account)
        full_query = f"{src.query} after:{after_str} before:{before_str}"
        print(f"  [Gmail CLI] Searching {src.label} ({masked}) ...")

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
        date_header = _extract_header(headers, "Date")

        pdfs: list[tuple[str, str]] = []
        html_chunks: list[str] = []
        _walk_parts(payload, pdfs, html_chunks)

        saved_pdfs: list[Path] = []
        for idx, (orig_name, att_id) in enumerate(pdfs):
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
                    print(f"    [WARN] Failed to download attachment for {src.key}: {exc}")
                    continue
            saved_pdfs.append(out_path)

        html_body = "\n".join(html_chunks)
        if src.parse_html_body and html_body:
            html_path = target_dir / f"{src.key}__{msg_id}.html"
            html_path.write_text(html_body, encoding="utf-8")

        date_summary = date_header[:25] if date_header else "unknown-date"
        print(f"    -> Found ({date_summary}) | PDFs: {len(saved_pdfs)}")
        results.append(
            FetchedStatement(
                source=src,
                account=masked,
                message_id=msg_id,
                subject=src.label,
                date_header=date_header,
                pdf_paths=saved_pdfs,
                html_body=html_body,
            )
        )

    return results


def fetch_statements_for_month(
    month_str: str,
    download_dir: Path,
    *,
    after_override: str | None = None,
    before_override: str | None = None,
    only_sources: set[str] | None = None,
    only_account: str | None = None,
    backend: str = "auto",
) -> list[FetchedStatement]:
    """Fetch matching statement emails and download PDF attachments for all configured sources."""
    after_str, before_str = compute_billing_window(month_str)
    if after_override:
        after_str = after_override
    if before_override:
        before_str = before_override

    target_dir = download_dir / month_str
    target_dir.mkdir(parents=True, exist_ok=True)

    selected: list[StatementSource] = []
    for src in STATEMENT_SOURCES:
        if only_sources and src.key not in only_sources:
            continue
        account = os.getenv(src.account_env, "").strip() or src.default_account
        if only_account and account.lower() != only_account.strip().lower():
            continue
        selected.append(src)

    resolved_backend = backend
    if resolved_backend == "auto":
        has_app_pw = bool(
            os.getenv("GMAIL_APP_PASSWORD_1", "").strip()
            or os.getenv("GMAIL_APP_PASSWORD_2", "").strip()
        )
        resolved_backend = "imap" if has_app_pw else "cli"

    if resolved_backend == "imap":
        return _fetch_via_imap(selected, after_str, before_str, target_dir)
    return _fetch_via_cli(selected, after_str, before_str, target_dir)
