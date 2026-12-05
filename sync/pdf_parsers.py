"""Local-only PDF decryption and Taiwan bank statement parsers.

All PDF passwords stay strictly in local memory via .env and are never logged or transmitted.
"""

from __future__ import annotations

import html
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pdfplumber
from pypdf import PdfReader


@dataclass
class ParsedField:
    item_name: str
    bank: str
    item_type: str  # "asset" | "liability" | "investment"
    amount: float | None = None
    shares: float | None = None
    avg_cost: float | None = None
    market_price: float | None = None
    currency: str = "TWD"
    source_label: str = ""
    statement_date: str = ""
    confidence: str = "high"  # "high" | "medium"
    raw_match: str = ""


@dataclass
class ParseReport:
    source_key: str
    source_label: str
    status: str  # "ok" | "needs_password" | "wrong_password" | "no_pdf" | "unmatched"
    fields: list[ParsedField] = field(default_factory=list)
    message: str = ""
    statement_date: str = ""


_NUM_RE = r"([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]+)?|[0-9]+(?:\.[0-9]+)?)"


def _parse_number(raw: str) -> float | None:
    cleaned = raw.replace(",", "").replace("NT$", "").replace("$", "").strip()
    try:
        return float(cleaned)
    except ValueError:
        return None


def get_password_candidates(password_env: str) -> list[str]:
    """Build ordered password candidates without ever printing them."""
    candidates: list[str] = []
    specific = os.getenv(password_env, "").strip()
    default_pw = os.getenv("DEFAULT_PDF_PASSWORD", "").strip()
    if specific:
        candidates.append(specific)
        candidates.append(specific.upper())
    if default_pw:
        candidates.append(default_pw)
        candidates.append(default_pw.upper())
    # Deduplicate preserving order
    seen: set[str] = set()
    unique: list[str] = []
    for c in candidates:
        if c and c not in seen:
            seen.add(c)
            unique.append(c)
    return unique


def extract_pdf_text(pdf_path: Path, passwords: list[str]) -> tuple[str | None, str]:
    """Decrypt locally and extract full text from PDF. Returns (text, status_code)."""
    # First check with pypdf whether encrypted and which password works
    reader = PdfReader(str(pdf_path))
    working_pw: str | None = None

    if reader.is_encrypted:
        if not passwords:
            return None, "needs_password"
        for pw in passwords:
            try:
                res = reader.decrypt(pw)
                if res != 0:
                    working_pw = pw
                    break
            except Exception:
                continue
        if working_pw is None:
            return None, "wrong_password"

    # Prefer pdfplumber for cleaner table/layout text extraction
    chunks: list[str] = []
    try:
        with pdfplumber.open(str(pdf_path), password=working_pw) as pdf:
            for page in pdf.pages:
                txt = page.extract_text(x_tolerance=2, y_tolerance=3) or ""
                if txt.strip():
                    chunks.append(txt)
    except Exception:
        # Fallback to pypdf text extraction
        for page in reader.pages:
            txt = page.extract_text() or ""
            if txt.strip():
                chunks.append(txt)

    return "\n".join(chunks), "ok"


def redact_text_for_inspection(text: str) -> str:
    """Redact Taiwan ID numbers, account numbers, and card numbers for safe debugging."""
    redacted = re.sub(r"\b[A-Z][1289]\d{8}\b", "<ID_REDACTED>", text)
    redacted = re.sub(r"\b\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4}\b", "<CARD_REDACTED>", redacted)
    redacted = re.sub(r"\b\d{10,16}\b", "<ACCT_REDACTED>", redacted)
    return redacted


def _search_amount(text: str, patterns: list[str]) -> tuple[float | None, str]:
    """Try ordered regex patterns and return first matched numeric value."""
    compact = re.sub(r"[ \t]+", " ", text)
    for pat in patterns:
        m = re.search(pat, compact, flags=re.IGNORECASE | re.MULTILINE)
        if m:
            val = _parse_number(m.group(1))
            if val is not None:
                return val, m.group(0)[:80]
    return None, ""


def _strip_html(raw_html: str) -> str:
    no_style = re.sub(r"<style[\s\S]*?</style>", " ", raw_html, flags=re.IGNORECASE)
    no_script = re.sub(r"<script[\s\S]*?</script>", " ", no_style, flags=re.IGNORECASE)
    no_tags = re.sub(r"<[^>]+>", " ", no_script)
    unescaped = html.unescape(no_tags)
    return re.sub(r"\s+", " ", unescaped).strip()


# ---------------------------------------------------------------------------
# Bank-specific statement parsers
# ---------------------------------------------------------------------------

def parse_landbank(text: str, label: str, date_str: str) -> list[ParsedField]:
    """Parse Land Bank (土地銀行) digital account ending balance.

    Note: Land Bank's general 電子交易對帳單 only lists transfer transactions without
    an ending balance column; only 數位存款對帳單 includes the 餘額 column.
    """
    # Digital account rows: "115.10.21 存款息 0.00 0.00 0.00" -> last numeric column is ending balance
    tx_rows = re.findall(
        rf"^\s*\d{{2,3}}\.\d{{2}}\.\d{{2}}\s+\S+\s+{_NUM_RE}\s+{_NUM_RE}\s+{_NUM_RE}",
        text,
        flags=re.MULTILINE,
    )
    if tx_rows:
        bal = _parse_number(tx_rows[-1][2])
        if bal is not None:
            return [
                ParsedField(
                    item_name="土地銀行台幣",
                    bank="土地銀行",
                    item_type="asset",
                    amount=bal,
                    currency="TWD",
                    source_label=f"{label}（數位存款餘額；若為主帳戶請手動確認）",
                    statement_date=date_str,
                    confidence="medium",
                    raw_match=f"數位存款末筆餘額 {tx_rows[-1][2]}",
                )
            ]

    patterns = [
        rf"(?:期末餘額|帳戶餘額|帳面餘額|結存餘額|目前餘額|活期儲蓄存款餘額|活期存款餘額)\s*[:：]?\s*(?:NT\$|TWD|新台幣|新臺幣)?\s*{_NUM_RE}",
        rf"(?:新臺幣|新台幣)\s*存款(?:合計|總額|餘額)\s*[:：]?\s*{_NUM_RE}",
    ]
    val, raw = _search_amount(text, patterns)
    if val is None:
        return []

    return [
        ParsedField(
            item_name="土地銀行台幣",
            bank="土地銀行",
            item_type="asset",
            amount=val,
            currency="TWD",
            source_label=label,
            statement_date=date_str,
            raw_match=raw,
        )
    ]


def parse_megabank(text: str, label: str, date_str: str) -> list[ParsedField]:
    """Parse Mega Bank (兆豐銀行) deposit balance and loan balance."""
    fields: list[ParsedField] = []

    deposit_val, deposit_raw = _search_amount(
        text,
        [
            rf"^存款\s+{_NUM_RE}\s+\d+%",
            rf"^合計\s+{_NUM_RE}\s+\d+%",
            rf"新台幣\s+\S+\s+{_NUM_RE}\s+\S*分行",
            rf"(?:臺幣存款(?:小計|合計|總額)|活期(?:儲蓄)?存款\s*餘額|存款餘額合計)\s*[:：]?\s*(?:NT\$|TWD)?\s*{_NUM_RE}",
        ],
    )
    if deposit_val is not None:
        fields.append(
            ParsedField(
                item_name="兆豐台幣",
                bank="兆豐銀行",
                item_type="asset",
                amount=deposit_val,
                currency="TWD",
                source_label=label,
                statement_date=date_str,
                raw_match=deposit_raw,
            )
        )

    loan_val, loan_raw = _search_amount(
        text,
        [
            rf"^貸款\s+{_NUM_RE}\s+\d+%",
            rf"^合計\s+[0-9,]+\s+\d+%\s+{_NUM_RE}\s+\d+%",
            rf"(?:放款(?:小計|合計|總額|餘額)|貸款(?:本金)?餘額|授信餘額)\s*[:：]?\s*(?:NT\$|TWD)?\s*{_NUM_RE}",
        ],
    )
    if loan_val is not None:
        fields.append(
            ParsedField(
                item_name="兆豐貸款",
                bank="兆豐銀行",
                item_type="liability",
                amount=loan_val,
                currency="TWD",
                source_label=label,
                statement_date=date_str,
                raw_match=loan_raw,
            )
        )

    return fields


def parse_post(text: str, label: str, date_str: str) -> list[ParsedField]:
    """Parse Chunghwa Post (中華郵政) savings & time deposit balances if present."""
    fields: list[ParsedField] = []

    saving_val, saving_raw = _search_amount(
        text,
        [
            rf"(?:存簿儲金(?:結存|餘額)|帳戶結存|結存金額|活期儲金餘額|期末餘額)\s*[:：]?\s*(?:NT\$|元)?\s*{_NUM_RE}",
        ],
    )
    if saving_val is not None:
        fields.append(
            ParsedField(
                item_name="郵局台幣",
                bank="中華郵政",
                item_type="asset",
                amount=saving_val,
                currency="TWD",
                source_label=label,
                statement_date=date_str,
                raw_match=saving_raw,
            )
        )

    term_val, term_raw = _search_amount(
        text,
        [
            rf"(?:定期儲金(?:結存|餘額|合計)|定存(?:餘額|合計))\s*[:：]?\s*(?:NT\$|元)?\s*{_NUM_RE}",
        ],
    )
    if term_val is not None:
        fields.append(
            ParsedField(
                item_name="郵局定存",
                bank="中華郵政",
                item_type="asset",
                amount=term_val,
                currency="TWD",
                source_label=label,
                statement_date=date_str,
                raw_match=term_raw,
            )
        )

    return fields


def parse_sinopac_bank(text: str, label: str, date_str: str) -> list[ParsedField]:
    """Parse SinoPac Bank (永豐銀行) consolidated statement."""
    val, raw = _search_amount(
        text,
        [
            rf"^臺幣\s+{_NUM_RE}\s*$",
            rf"新臺幣\s+活期(?:儲蓄)?存款\s+\S+\s+{_NUM_RE}",
            rf"^存款\s+{_NUM_RE}\s*$",
            rf"(?:臺幣存款(?:小計|合計|總計)|新臺幣活期(?:儲蓄)?存款(?:餘額|合計)?)\s*[:：]?\s*(?:NT\$|TWD)?\s*{_NUM_RE}",
        ],
    )
    if val is None:
        return []
    return [
        ParsedField(
            item_name="永豐台幣",
            bank="永豐銀行",
            item_type="asset",
            amount=val,
            currency="TWD",
            source_label=label,
            statement_date=date_str,
            raw_match=raw,
        )
    ]


def parse_credit_card_bill(text: str, item_name: str, bank: str, label: str, date_str: str) -> list[ParsedField]:
    """Generic parser for Taiwan credit card statement total amount due."""
    val, raw = _search_amount(
        text,
        [
            rf"=?\s*本期累計應繳金額\s*[:：]?\s*(?:NT\$|TWD|\$)?\s*{_NUM_RE}",
            rf"(?<!上期)本期應繳總金額\s*[:：]?\s*(?:NT\$|TWD|\$)?\s*{_NUM_RE}",
            rf"(?<!上期)本期應繳金額(?:合計)?\s*[:：]?\s*(?:NT\$|TWD|\$)?\s*{_NUM_RE}",
            rf"(?<!上期)(?:新臺幣|台幣)?應繳總金額\s*[:：]?\s*(?:NT\$|TWD|\$)?\s*{_NUM_RE}",
        ],
    )
    if val is None:
        return []
    return [
        ParsedField(
            item_name=item_name,
            bank=bank,
            item_type="liability",
            amount=val,
            currency="TWD",
            source_label=label,
            statement_date=date_str,
            raw_match=raw,
        )
    ]


def parse_cathay_card_html(html_body: str, label: str, date_str: str) -> list[ParsedField]:
    """Parse Cathay United Bank credit card summary directly from HTML email body (no password needed!)."""
    plain = _strip_html(html_body)
    return parse_credit_card_bill(plain, "國泰卡費", "國泰世華", label, date_str)


def parse_cathaysec_foreign(text: str, label: str, date_str: str) -> list[ParsedField]:
    """Parse Cathay Securities Offshore Stocks Inventory table (shares, avgCost, closing price)."""
    fields: list[ParsedField] = []
    # Restrict parsing to the Inventory & P/L section so trade history rows aren't misread
    inv_marker = "海外股票庫存及投資損益"
    section = text.split(inv_marker, 1)[1] if inv_marker in text else text
    end_marker = "《重要公告》"
    if end_marker in section:
        section = section.split(end_marker, 1)[0]

    # Cathay Sec PDF layout per holding (3 lines):
    #   USD 5,352.20 2026/10/30 279.8400 4,375.78 -976.42 -18.24% -18.20%
    #   GOOGL Alphabet Inc 美國 US 15.636730
    #   USD 5,352.20 2026/10/30 1.0000 4,375.78 -976.42 -18.24% VIEW
    lines = [ln.strip() for ln in section.splitlines() if ln.strip()]
    for idx, ln in enumerate(lines):
        m_stock = re.match(
            rf"^([A-Z]{{1,5}})\s+.+?\s+(?:US|HK|JP|TW)\s+{_NUM_RE}$",
            ln,
        )
        if not m_stock:
            continue
        ticker = m_stock.group(1)
        shares = _parse_number(m_stock.group(2))
        if not shares or shares <= 0:
            continue

        currency = "USD"
        avg_cost: float | None = None
        close_price: float | None = None

        if idx > 0:
            m_prev = re.match(
                rf"^([A-Z]{{3}})\s+{_NUM_RE}\s+\d{{4}}/\d{{2}}/\d{{2}}\s+{_NUM_RE}\s+",
                lines[idx - 1],
            )
            if m_prev:
                currency = m_prev.group(1)
                total_cost = _parse_number(m_prev.group(2))
                close_price = _parse_number(m_prev.group(3))
                if total_cost is not None and shares > 0:
                    avg_cost = round(total_cost / shares, 4)

        fields.append(
            ParsedField(
                item_name=ticker,
                bank="股票與投資",
                item_type="investment",
                shares=shares,
                avg_cost=avg_cost,
                market_price=close_price,
                currency=currency,
                source_label=label,
                statement_date=date_str,
                confidence="high",
                raw_match=f"{ticker} shares={shares}, avgCost={avg_cost}, close={close_price}",
            )
        )
    return fields


def parse_cathaysec_tw(text: str, label: str, date_str: str) -> list[ParsedField]:
    """Parse Cathay Securities Taiwan stock monthly statement (when switched back to PDF)."""
    fields: list[ParsedField] = []
    known = [
        ("009816", "凱基台灣TOP50"),
        ("2014", "中鴻"),
        ("2308", "台達電"),
        ("2454", "聯發科"),
    ]
    for code, name in known:
        m = re.search(
            rf"(?:\b{code}\b|{re.escape(name)})[^\n]{{0,60}}?{_NUM_RE}\s*股?",
            text,
        )
        if m:
            shares = _parse_number(m.group(1))
            if shares is not None and shares > 0:
                fields.append(
                    ParsedField(
                        item_name=name,
                        bank="股票與投資",
                        item_type="investment",
                        shares=shares,
                        currency="TWD",
                        source_label=label,
                        statement_date=date_str,
                        confidence="medium",
                        raw_match=m.group(0)[:80],
                    )
                )
    return fields


def parse_statement(
    source_key: str,
    source_label: str,
    password_env: str,
    date_header: str,
    pdf_paths: list[Path],
    html_body: str = "",
) -> ParseReport:
    """Dispatch statement parsing by source key."""
    # Cathay credit card can be parsed straight from email HTML without PDF password
    if source_key == "cathay_card" and html_body:
        fields = parse_cathay_card_html(html_body, source_label, date_header)
        if fields:
            return ParseReport(
                source_key=source_key,
                source_label=source_label,
                status="ok",
                fields=fields,
                message="Parsed directly from email HTML body (no password needed)",
                statement_date=date_header,
            )

    if not pdf_paths:
        return ParseReport(
            source_key=source_key,
            source_label=source_label,
            status="no_pdf",
            message="No PDF attachment found (e.g. App-only statement)",
            statement_date=date_header,
        )

    passwords = get_password_candidates(password_env)
    combined_text: list[str] = []

    for p in pdf_paths:
        text, status = extract_pdf_text(p, passwords)
        if status != "ok":
            return ParseReport(
                source_key=source_key,
                source_label=source_label,
                status=status,
                message=f"{status} for {p.name} (check {password_env} or DEFAULT_PDF_PASSWORD in sync/.env)",
                statement_date=date_header,
            )
        if text:
            combined_text.append(text)

    full_text = "\n".join(combined_text)

    if source_key in ("landbank_digital", "landbank_statement"):
        fields = parse_landbank(full_text, source_label, date_header)
    elif source_key == "megabank":
        fields = parse_megabank(full_text, source_label, date_header)
    elif source_key == "post":
        fields = parse_post(full_text, source_label, date_header)
    elif source_key == "sinopac_bank":
        fields = parse_sinopac_bank(full_text, source_label, date_header)
    elif source_key == "sinopac_card":
        fields = parse_credit_card_bill(full_text, "永豐卡費", "永豐銀行", source_label, date_header)
    elif source_key == "taishin_card":
        fields = parse_credit_card_bill(full_text, "台新卡費", "台新銀行", source_label, date_header)
    elif source_key == "cathay_card":
        fields = parse_credit_card_bill(full_text, "國泰卡費", "國泰世華", source_label, date_header)
    elif source_key == "cathaysec_foreign":
        fields = parse_cathaysec_foreign(full_text, source_label, date_header)
    elif source_key == "cathaysec_tw":
        fields = parse_cathaysec_tw(full_text, source_label, date_header)
    elif source_key == "taishin_bank":
        val, raw = _search_amount(
            full_text,
            [rf"(?:新臺幣活期(?:儲蓄)?存款|台幣存款(?:合計|餘額))\s*[:：]?\s*(?:NT\$|TWD)?\s*{_NUM_RE}"],
        )
        fields = (
            [
                ParsedField(
                    item_name="台新台幣",
                    bank="台新銀行",
                    item_type="asset",
                    amount=val,
                    currency="TWD",
                    source_label=source_label,
                    statement_date=date_header,
                    raw_match=raw,
                )
            ]
            if val is not None
            else []
        )
    else:
        fields = []

    if not fields:
        if source_key in ("post", "landbank_statement"):
            return ParseReport(
                source_key=source_key,
                source_label=source_label,
                status="no_pdf",
                message="此份對帳單僅含交易轉帳明細、不含帳戶期末餘額，將自動沿用上期數值並標註待確認",
                statement_date=date_header,
            )
        return ParseReport(
            source_key=source_key,
            source_label=source_label,
            status="unmatched",
            message=(
                f"Decrypted {pdf_paths[0].name} successfully, but no parser rule matched yet. "
                f"Run `--inspect \"{pdf_paths[0]}\"` to inspect redacted layout."
            ),
            statement_date=date_header,
        )

    return ParseReport(
        source_key=source_key,
        source_label=source_label,
        status="ok",
        fields=fields,
        message=f"Extracted {len(fields)} field(s)",
        statement_date=date_header,
    )
