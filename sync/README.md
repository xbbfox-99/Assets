# WabiBalance 每月 16 號對帳單自動同步模組 (`sync/`)

本模組負責從兩個 Gmail 帳號（於本機 `sync/.env` 設定）抓取「**上月 17 日 ～ 本月 16 日**」的各家銀行／證券電子對帳單，於**電腦本機解密 PDF**、抽取期末餘額與本期應繳卡費，並將結果寫入 Firebase Firestore（`users/{uid}/settings/autoSyncDraft`），讓您在手機或電腦打開 `WabiBalance` App 即可一鍵核對入帳。

---

## 1. 初次設定（只需做一次）

1. 將 [`sync/.env.example`](.env.example) 複製為 `sync/.env`（`.env` 已在 `.gitignore` 中，絕不會被上傳到 GitHub）。
2. 用記事本打開 `sync/.env`，填入：
   - `DEFAULT_PDF_PASSWORD`：您的身分證字號（英文大寫，適用土銀、兆豐、郵局、永豐、國泰、國泰證券）
   - `TAISHIN_PDF_PASSWORD`：台新信用卡帳單密碼（身分證後 2 碼 ＋ 生日月日 4 碼，共 6 碼）
   - `MEGABANK_PDF_PASSWORD`：若兆豐有自訂密碼請填寫（否則留空自動沿用 `DEFAULT_PDF_PASSWORD`）
   - `WABI_PASSCODE`：您登入 WabiBalance 網頁使用的 Passcode（用於寫入 Firebase 雲端草稿）

---

## 2. 本機測試（先不寫雲端，只看解析結果）

我們已預先將 `2026-11` 的 PDF 下載在 `sync/downloads/2026-11/`，填好 `sync/.env` 後可直接執行本機解析測試：

```powershell
& .\sync\.venv\Scripts\python.exe .\sync\sync_statements.py --month 2026-11 --local-only --dry-run
```

執行後可打開 `sync/output/2026-11-draft.json` 檢查各家抓出來的數字是否正確。

### 若某家銀行顯示 `unmatched`（尚未命中文字規則）
請執行以下指令印出**去識別化（已自動遮蔽身分證與帳號）**的文字排版：

```powershell
& .\sync\.venv\Scripts\python.exe .\sync\sync_statements.py --inspect .\sync\downloads\2026-11\檔名.pdf
```
（若是台新信用卡 PDF，請加上 `--password-env TAISHIN_PDF_PASSWORD`。）

---

## 3. 正式同步到手機／雲端 App

確認數字無誤後，拿掉 `--dry-run` 即可推送草稿至 Firebase：

```powershell
& .\sync\.venv\Scripts\python.exe .\sync\sync_statements.py --month 2026-11 --local-only
```

推送完成後，打開手機或電腦上的 WabiBalance 首頁，上方會出現 **「對帳單草稿已同步 → 檢視入帳」** 卡片：
- 綠色標籤「**已自動同步**」：直接從對帳單抓出的金額
- 橘色標籤「**沿用上期・待確認**」：抓不到的項目（如國泰世華活存、中鋼持股信託等），補填或確認後按「確認儲存全部」即完成當月結算！

---

## 4. 完整抓取（每月 16 號流程）

在 Antigravity 內（或透過每月 16 號自動排程）執行三個步驟：
1. `$env:AGY_ACCOUNT = "<GMAIL_ACCOUNT_1>"; .\sync\.venv\Scripts\python.exe .\sync\sync_statements.py --account <GMAIL_ACCOUNT_1> --download-only`
2. `$env:AGY_ACCOUNT = "<GMAIL_ACCOUNT_2>"; .\sync\.venv\Scripts\python.exe .\sync\sync_statements.py --account <GMAIL_ACCOUNT_2> --download-only`
3. `.\sync\.venv\Scripts\python.exe .\sync\sync_statements.py --local-only`
