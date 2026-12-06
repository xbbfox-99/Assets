import { GoogleGenAI } from '@google/genai';
import { doc, setDoc } from 'firebase/firestore';
import { db } from './firebase';
import { ProjectItem } from '../constants';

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

function fileToBase64(file: File): Promise<{ mimeType: string; data: string }> {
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

export async function parseScreenshotsWithGemini(
  files: File[],
  items: ProjectItem[],
  apiKeyOverride?: string
): Promise<ScreenshotExtractedItem[]> {
  const apiKey = (apiKeyOverride || getSavedGeminiApiKey()).trim();
  if (!apiKey) {
    throw new Error('NO_API_KEY');
  }

  const ai = new GoogleGenAI({ apiKey });
  const imageParts = await Promise.all(
    files.map(async (file) => {
      const { mimeType, data } = await fileToBase64(file);
      return {
        inlineData: { mimeType, data },
      };
    })
  );

  const catalog = items.map((it) => ({
    itemId: it.id,
    name: it.name,
    bank: it.bank,
    type: it.type,
    category: it.category,
    symbol: it.symbol || '',
    currency: it.currency || 'TWD',
  }));

  const prompt = `你是專業的台灣財務資產截圖辨識助理。
使用者上傳了「集保e手掌握」、銀行網銀、信用卡或券商 App 的截圖。
請從截圖中辨識出明確顯示的餘額、卡費、貸款餘額或持股資訊，並**只對應**到以下使用者的資產項目清單：

${JSON.stringify(catalog, null, 2)}

嚴格規則：
1. 只輸出截圖中「清楚看得到數字」的項目，沒出現或不確定的項目絕對不要猜測或編造。
2. 金額與股數請輸出純數字（去除逗號與幣別符號，例如 115534 或 15.63673）。
3. 若項目 type 為 "asset" 或 "liability"，填寫 "amount"（若是外幣帳戶如 USD/JPY，請填原幣餘額並設定 currency）。
4. 若項目 type 為 "investment"，請依截圖可見資訊填寫 "shares"（股數，注意台股 1 張 = 1000 股，若截圖顯示「張」請換算成股數；若已顯示股數請直接填股數），若同時有顯示均價／成本與現價則一併填寫 "avgCost" 與 "marketPrice"。
5. 回傳嚴格 JSON 格式物件：
{
  "matches": [
    {
      "itemId": "對應清單中的 itemId",
      "name": "對應清單中的 name",
      "amount": 12345,
      "shares": null,
      "avgCost": null,
      "marketPrice": null,
      "currency": "TWD",
      "note": "簡短說明從截圖哪裡辨識到（15字內）"
    }
  ]
}`;

  const candidateModels = ['gemini-3.5-flash', 'gemini-flash-latest', 'gemini-3.5-flash-lite'];
  let response: any = null;
  let lastErr: any = null;
  for (const model of candidateModels) {
    try {
      response = await ai.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [{ text: prompt }, ...imageParts],
          },
        ],
        config: {
          responseMimeType: 'application/json',
          temperature: 0.1,
        },
      });
      break;
    } catch (err: any) {
      lastErr = err;
      // Only retry with fallback model on 404/model-unavailable errors
      const msg = String(err?.message || '');
      if (err?.status === 404 || msg.includes('404') || msg.includes('no longer available')) {
        continue;
      }
      throw err;
    }
  }
  if (!response) {
    throw lastErr || new Error('Gemini 模型呼叫失敗');
  }

  const text = (response.text || '').trim();
  if (!text) return [];

  const parsed = JSON.parse(text);
  const matches = Array.isArray(parsed) ? parsed : parsed?.matches;
  if (!Array.isArray(matches)) return [];

  const validIds = new Set(items.map((i) => i.id));
  return matches.filter(
    (m: any): m is ScreenshotExtractedItem =>
      m && typeof m.itemId === 'string' && validIds.has(m.itemId)
  );
}
