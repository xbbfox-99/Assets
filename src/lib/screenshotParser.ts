import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { doc, setDoc } from 'firebase/firestore';
import { db } from './firebase';
import { ProjectItem } from '../constants';
import { getEffectiveSymbol } from './stockHelper';

export interface ScreenshotExtractedItem {
  itemId: string;
  name: string;
  amount?: number | null;
  shares?: number | null;
  avgCost?: number | null;
  marketPrice?: number | null;
  currency?: string | null;
  note?: string;
}

export interface ScreenshotNewInvestment {
  name: string;
  symbol: string;
  shares: number;
  avgCost?: number | null;
  marketPrice?: number | null;
  currency: 'TWD' | 'USD' | 'JPY' | 'EUR';
  category?: 'stock' | 'crypto';
  note?: string;
}

export interface ScreenshotParseResult {
  matches: ScreenshotExtractedItem[];
  newInvestments: ScreenshotNewInvestment[];
}

const STORAGE_KEY = 'wabi_gemini_api_key';

export function getSavedGeminiApiKey(): string {
  try {
    const local = localStorage.getItem(STORAGE_KEY)?.trim();
    if (local) return local;
  } catch {
    // ignore storage access errors
  }
  const envKey = (typeof process !== 'undefined' && process.env?.GEMINI_API_KEY) || '';
  return envKey && envKey !== 'undefined' ? envKey.trim() : '';
}

export function saveGeminiApiKey(key: string): void {
  try {
    const trimmed = key.trim();
    if (trimmed) {
      localStorage.setItem(STORAGE_KEY, trimmed);
    } else {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

export async function saveGeminiApiKeyEverywhere(uid: string | undefined, key: string): Promise<void> {
  const trimmed = key.trim();
  saveGeminiApiKey(trimmed);
  if (!uid) return;
  await setDoc(
    doc(db, `users/${uid}/settings`, 'preferences'),
    {
      geminiApiKey: trimmed,
      updatedAt: new Date().toISOString(),
    },
    { merge: true }
  );
}

function fileToRawBase64(file: File): Promise<{ mimeType: string; data: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      const base64 = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
      resolve({
        mimeType: file.type || 'image/png',
        data: base64,
      });
    };
    reader.onerror = () => reject(new Error(`無法讀取圖片：${file.name}`));
    reader.readAsDataURL(file);
  });
}

/**
 * Resize tall mobile screenshots to <= 1600px on the longest edge and encode as JPEG (0.85)
 * to shrink 3-6 MB phone PNGs down to ~100-150 KB while keeping tiny decimals crisp.
 */
async function compressImageToBase64(file: File): Promise<{ mimeType: string; data: string }> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return fileToRawBase64(file);
  }
  const MAX_EDGE = 1600;
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        URL.revokeObjectURL(url);
        let { width, height } = img;
        const maxDim = Math.max(width, height);
        if (maxDim > MAX_EDGE) {
          const scale = MAX_EDGE / maxDim;
          width = Math.max(1, Math.round(width * scale));
          height = Math.max(1, Math.round(height * scale));
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          fileToRawBase64(file).then(resolve);
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        const commaIdx = dataUrl.indexOf(',');
        const data = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
        resolve({ mimeType: 'image/jpeg', data });
      } catch {
        fileToRawBase64(file).then(resolve);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      fileToRawBase64(file).then(resolve);
    };
    img.src = url;
  });
}

function toCleanNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const cleaned = String(v).replace(/[,$\sNTUSDM股張]/gi, '').replace(/[^0-9.\-]/g, '');
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function normalizeCurrency(v: unknown, symbol = ''): 'TWD' | 'USD' | 'JPY' | 'EUR' {
  const s = String(v || '').trim().toUpperCase();
  if (s === 'USD' || s === 'US' || s === '美金' || s === '美元') return 'USD';
  if (s === 'JPY' || s === 'JP' || s === '日幣' || s === '日圓') return 'JPY';
  if (s === 'EUR' || s === 'EU' || s === '歐元') return 'EUR';
  if (s === 'TWD' || s === 'NTD' || s === 'TW' || s === '台幣' || s === '新台幣') return 'TWD';
  // Infer from symbol if currency omitted: pure letters (e.g. VOO, NOK, GOOGL) -> USD
  if (/^[A-Z]{1,6}$/.test(symbol)) return 'USD';
  return 'TWD';
}

function extractJsonObject(raw: string): any {
  const trimmed = raw.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(unfenced);
}

function buildCompactPrompt(items: ProjectItem[]): string {
  const catalog = items.map((it) => ({
    id: it.id,
    n: it.name,
    b: it.bank,
    t: it.type === 'investment' ? 'inv' : it.type === 'liability' ? 'lia' : 'ast',
    s: it.type === 'investment' ? (getEffectiveSymbol(it) || it.symbol || '') : (it.symbol || ''),
    c: it.currency || 'TWD',
  }));

  return `你是台灣財務截圖辨識專家，擅長「國泰證券 App（台股／海外股票美股庫存）」、「集保e手掌握」與銀行／信用卡網銀截圖。
請精準擷取截圖中清楚可見的餘額、卡費、貸款或股票庫存數字。

既有清單(id=itemId, n=名稱, b=機構, t=ast資產/lia負債/inv投資, s=代號, c=幣別):
${JSON.stringify(catalog)}

【國泰證券 App 與券商庫存欄位規則】
1. 股數 shares：讀「總股數」「庫存股數」「現股」，保留完整小數（如 10.52551、155）；若單位為「張」則 1張=1000股。
2. 均價 avgCost：讀「成交均價」「均價」「成本均價」（每股成本，如 12.163613、693.762107）。
3. 現價 marketPrice：讀「最新價」「現價」「市價」（每股單價，如 7.92、669.37）。
4. 嚴禁混淆：「總預估現值」「總成本」「總預估損益」是加總金額，絕不可填入 avgCost 或 marketPrice！請用來驗證 shares×marketPrice≈總預估現值、shares×avgCost≈總成本。
5. 幣別 currency：畫面顯示「海外股票」「美股」「碎股」或英文美股代號→"USD"；「台股」或 4~6 碼台股代號→"TWD"。
6. 代號推斷：即使上方代號被捲動切掉只剩中文股名，也要補上正確標準代號 symbol（如 諾基亞→NOK、Vanguard S&P 500 ETF→VOO、字母→GOOGL、輝達→NVDA、台積電→2330、台達電→2308）。

【輸出規則】
- 符合既有清單（可用代號 s、名稱 n 或中英文對應比對）→ 放進 matches（帶對應 itemId）。
- 截圖中清楚出現、但**不在既有清單內**的股票／ETF／加密貨幣 → 務必放進 newInvestments，絕對不要漏掉！
- 沒出現或不確定的欄位填 null，不可猜測。
- 只回傳嚴格 JSON：
{"matches":[{"itemId":"i6","name":"GOOGL","amount":null,"shares":15.6,"avgCost":175.2,"marketPrice":190.5,"currency":"USD","note":"國泰美股庫存"}],"newInvestments":[{"name":"VOO","symbol":"VOO","shares":10.52551,"avgCost":693.762107,"marketPrice":669.37,"currency":"USD","category":"stock","note":"國泰美股庫存"}]}`;
}

async function analyzeSingleImage(
  ai: GoogleGenAI,
  prompt: string,
  imagePart: { inlineData: { mimeType: string; data: string } }
): Promise<any> {
  const attempts: Array<{ model: string; thinkingConfig?: any }> = [
    { model: 'gemini-3.5-flash', thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } },
    { model: 'gemini-3.5-flash-lite', thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } },
    { model: 'gemini-flash-latest', thinkingConfig: { thinkingBudget: 0 } },
  ];

  let lastErr: any = null;
  for (const attempt of attempts) {
    try {
      const config: any = {
        responseMimeType: 'application/json',
        temperature: 0,
      };
      if (attempt.thinkingConfig) {
        config.thinkingConfig = attempt.thinkingConfig;
      }

      const response = await ai.models.generateContent({
        model: attempt.model,
        contents: [
          {
            role: 'user',
            parts: [{ text: prompt }, imagePart],
          },
        ],
        config,
      });

      const text = (response.text || '').trim();
      return text ? extractJsonObject(text) : { matches: [], newInvestments: [] };
    } catch (err: any) {
      lastErr = err;
      const msg = String(err?.message || '');
      // If thinkingConfig isn't supported by this model variant, retry same model without thinkingConfig
      if (attempt.thinkingConfig && (msg.includes('thinking') || msg.includes('Thinking'))) {
        try {
          const response = await ai.models.generateContent({
            model: attempt.model,
            contents: [{ role: 'user', parts: [{ text: prompt }, imagePart] }],
            config: { responseMimeType: 'application/json', temperature: 0 },
          });
          const text = (response.text || '').trim();
          return text ? extractJsonObject(text) : { matches: [], newInvestments: [] };
        } catch (retryErr: any) {
          lastErr = retryErr;
        }
      }
      if (err?.status === 404 || msg.includes('404') || msg.includes('no longer available')) {
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new Error('Gemini 模型呼叫失敗');
}

export async function parseScreenshotsWithGemini(
  files: File[],
  items: ProjectItem[],
  apiKeyOverride?: string
): Promise<ScreenshotParseResult> {
  const apiKey = (apiKeyOverride || getSavedGeminiApiKey()).trim();
  if (!apiKey) {
    throw new Error('NO_API_KEY');
  }

  const ai = new GoogleGenAI({ apiKey });
  const prompt = buildCompactPrompt(items);

  // Compress images in parallel (~25ms each), then call Gemini in parallel per image
  // so 2-3 Cathay Securities screenshots finish in the same ~2-4s as a single image.
  const compressedParts = await Promise.all(
    files.map(async (file) => {
      const { mimeType, data } = await compressImageToBase64(file);
      return { inlineData: { mimeType, data } };
    })
  );

  const rawResults = await Promise.all(
    compressedParts.map((part) => analyzeSingleImage(ai, prompt, part))
  );

  // Lookup indexes for existing items
  const itemById = new Map<string, ProjectItem>();
  const investBySymbol = new Map<string, ProjectItem>();
  const investByName = new Map<string, ProjectItem>();

  for (const it of items) {
    itemById.set(it.id, it);
    if (it.type === 'investment') {
      const sym = getEffectiveSymbol(it).toUpperCase();
      if (sym && !investBySymbol.has(sym)) investBySymbol.set(sym, it);
      const normName = it.name.trim().toUpperCase();
      if (normName && !investByName.has(normName)) investByName.set(normName, it);
    }
  }

  const mergedMatches = new Map<string, ScreenshotExtractedItem>();
  const mergedNewInvs = new Map<string, ScreenshotNewInvestment>();

  const upsertMatch = (entry: ScreenshotExtractedItem) => {
    const prev = mergedMatches.get(entry.itemId);
    if (!prev) {
      mergedMatches.set(entry.itemId, entry);
      return;
    }
    mergedMatches.set(entry.itemId, {
      itemId: entry.itemId,
      name: entry.name || prev.name,
      amount: entry.amount ?? prev.amount ?? null,
      shares: entry.shares ?? prev.shares ?? null,
      avgCost: entry.avgCost ?? prev.avgCost ?? null,
      marketPrice: entry.marketPrice ?? prev.marketPrice ?? null,
      currency: entry.currency || prev.currency || null,
      note: entry.note || prev.note,
    });
  };

  for (const parsed of rawResults) {
    const rawMatches = Array.isArray(parsed) ? parsed : parsed?.matches;
    if (Array.isArray(rawMatches)) {
      for (const m of rawMatches) {
        if (!m || typeof m.itemId !== 'string' || !itemById.has(m.itemId)) continue;
        const target = itemById.get(m.itemId)!;
        const amount = toCleanNumber(m.amount);
        const shares = toCleanNumber(m.shares);
        const avgCost = toCleanNumber(m.avgCost);
        const marketPrice = toCleanNumber(m.marketPrice);

        if (target.type === 'investment' && shares === null && avgCost === null && marketPrice === null) {
          continue;
        }
        if (target.type !== 'investment' && amount === null) {
          continue;
        }

        upsertMatch({
          itemId: target.id,
          name: target.name,
          amount,
          shares,
          avgCost,
          marketPrice,
          currency: m.currency ? normalizeCurrency(m.currency, getEffectiveSymbol(target)) : null,
          note: typeof m.note === 'string' ? m.note.trim() : undefined,
        });
      }
    }

    const rawNew = parsed?.newInvestments;
    if (Array.isArray(rawNew)) {
      for (const n of rawNew) {
        if (!n) continue;
        const rawName = String(n.name || '').trim();
        const rawSym = String(n.symbol || '').trim().toUpperCase().replace(/\.(TW|TWO)$/i, '');
        const resolvedSym = (rawSym || getEffectiveSymbol({ name: rawName, symbol: rawSym })).toUpperCase();
        const shares = toCleanNumber(n.shares);
        const avgCost = toCleanNumber(n.avgCost);
        const marketPrice = toCleanNumber(n.marketPrice);

        if (!rawName && !resolvedSym) continue;
        if (shares === null && avgCost === null && marketPrice === null) continue;

        const currency = normalizeCurrency(n.currency, resolvedSym);

        // If this "new" investment actually matches an existing item by symbol or name, promote to matches!
        const existingTarget =
          (resolvedSym ? investBySymbol.get(resolvedSym) : undefined) ||
          (rawName ? investByName.get(rawName.toUpperCase()) : undefined);

        if (existingTarget) {
          upsertMatch({
            itemId: existingTarget.id,
            name: existingTarget.name,
            shares,
            avgCost,
            marketPrice,
            currency,
            note: typeof n.note === 'string' ? n.note.trim() : undefined,
          });
          continue;
        }

        // Clean display name: for long English US ETF names when symbol exists (e.g. "Vanguard S&P 500 ETF" + "VOO"),
        // keep it concise; for Chinese names like "諾基亞" + "NOK", keep Chinese name (badge shows NOK).
        let displayName = rawName || resolvedSym;
        if (currency === 'USD' && resolvedSym && /^[A-Za-z0-9\s&.\-()]+$/.test(displayName) && displayName.length > 14) {
          displayName = resolvedSym;
        }

        const dedupKey = resolvedSym || displayName.toUpperCase();
        const prev = mergedNewInvs.get(dedupKey);
        if (!prev) {
          mergedNewInvs.set(dedupKey, {
            name: displayName,
            symbol: resolvedSym,
            shares: shares ?? 0,
            avgCost,
            marketPrice,
            currency,
            category: n.category === 'crypto' ? 'crypto' : 'stock',
            note: typeof n.note === 'string' ? n.note.trim() : undefined,
          });
        } else {
          mergedNewInvs.set(dedupKey, {
            ...prev,
            shares: shares ?? prev.shares,
            avgCost: avgCost ?? prev.avgCost ?? null,
            marketPrice: marketPrice ?? prev.marketPrice ?? null,
            note: (typeof n.note === 'string' && n.note.trim()) || prev.note,
          });
        }
      }
    }
  }

  return {
    matches: Array.from(mergedMatches.values()),
    newInvestments: Array.from(mergedNewInvs.values()),
  };
}
