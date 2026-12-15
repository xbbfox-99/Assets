# WabiBalance 雲端每月 16 號對帳單自動同步模組 (`sync/`)

本模組已遷移至 **GitHub Actions 雲端排程**（[`.github/workflows/monthly-sync.yml`](../.github/workflows/monthly-sync.yml)），不需電腦開機即可於**每月 16 號 20:00（台灣時間）**自動執行：
1. 透過 **Gmail IMAP SSL（使用 Google 應用程式密碼）** 抓取兩個 Gmail 帳號於「**上月 17 日 ～ 本月 16 日**」收到的各家銀行／證券電子對帳單。
2. 於 GitHub Actions 臨時執行環境記憶體中解密 PDF、抽取期末餘額與卡費（流程結束自動刪除所有暫存檔）。
3. 結合即時股價與匯率，將結果寫入 Firebase Firestore（`users/{uid}/settings/autoSyncDraft`），打開手機或電腦上的 `WabiBalance` App 即可一鍵核對入帳。

---

## 1. 雲端一次性設定（GitHub Actions Secrets）

前往 GitHub 倉庫：**Settings → Secrets and variables → Actions → New repository secret**，新增以下加密密鑰：

| Secret 名稱 | 必填 | 說明 |
| --- | :---: | --- |
| `GMAIL_ACCOUNT_1` | ✅ | 第一個收帳單的 Gmail 信箱（土銀、兆豐） |
| `GMAIL_APP_PASSWORD_1` | ✅ | 第一個 Gmail 的 16 碼 **Google 應用程式密碼** |
| `GMAIL_ACCOUNT_2` | ✅ | 第二個收帳單的 Gmail 信箱（郵局、永豐、台新、國泰） |
| `GMAIL_APP_PASSWORD_2` | ✅ | 第二個 Gmail 的 16 碼 **Google 應用程式密碼** |
| `DEFAULT_PDF_PASSWORD` | ✅ | 銀行 PDF 預設密碼（身分證字號，英文大寫） |
| `TAISHIN_PDF_PASSWORD` | ✅ | 台新信用卡帳單密碼（身分證後 2 碼＋生日 4 碼） |
| `WABI_PASSCODE` | ✅ | 登入 WabiBalance 網頁使用的 Passcode（更換密碼後請同步更新） |
| `MEGABANK_PDF_PASSWORD` 等 | 選填 | 若特定銀行有自訂 PDF 密碼才需設定 |
| `BITOPRO_API_KEY` / `SECRET` / `EMAIL` | 選填 | 若需自動同步 BitoPro BTC 餘額才需設定 |

> **如何取得 Google 應用程式密碼（App Password）？**
> 1. 登入 [Google 帳戶 → 安全性](https://myaccount.google.com/security)，確認已開啟「兩步驟驗證」。
> 2. 搜尋並進入「應用程式密碼（App passwords）」，輸入名稱（例如 `WabiBalance Sync`）即可產生 16 碼密碼（含空格也沒關係，程式會自動去除空格）。
> 3. 確認該 Gmail 的「設定 → 轉寄和 POP/IMAP」已啟用 IMAP（預設通常已啟用）。

---

## 2. 立即手動測試雲端同步

設定完 Secrets 後，不必等到 16 號：
1. 到 GitHub 倉庫的 **Actions** 頁籤。
2. 左側選擇 **Monthly Gmail Statement Sync (16th)**。
3. 點擊右上角 **Run workflow**（可勾選 `dry_run` 先做不寫入 Firestore 的純測試，或直接執行同步草稿）。

執行完成後打開 WabiBalance 首頁，上方即會出現 **「對帳單草稿已同步 → 檢視入帳」** 橫幅：
- 綠色標籤「**已自動同步**」：直接從對帳單抓出的金額
- 橘色標籤「**沿用上期・待確認**」：對帳單不含餘額的項目，核對後按「確認儲存全部」即可完成結算。

---

## 3. 每日股價自動更新（同樣已雲端化）

[`.github/workflows/update-prices.yml`](../.github/workflows/update-prices.yml) 會在每個交易日（週一至週五 14:30 及隔日 05:30 台灣時間）自動抓取全市場台股（TWSE + TPEx）、美股、加密貨幣與外幣匯率並更新 `prices-data` 分支，**無須設定任何 Secrets**，直接生效。
