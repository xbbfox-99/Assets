/**
 * Fetches all Taiwan listed (TWSE) + OTC (TPEx) closing prices, popular US stocks/ETFs,
 * major crypto prices, and live FX rates into a single compact JSON file for GitHub Pages.
 *
 * Usage:
 *   node scripts/update-prices.mjs [output-path]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUTPUT_PATH = path.resolve(process.argv[2] || path.join(__dirname, '..', 'prices.json'));

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  Accept: 'application/json',
};

const US_SYMBOLS = [
  // User's known holdings & popular ETFs/stocks
  'GOOGL', 'GOOG', 'VOO', 'NOK', 'MU',
  'AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN', 'META', 'TSM',
  'SPY', 'QQQ', 'QQQM', 'VTI', 'VT', 'VXUS', 'SCHD', 'SMH', 'SOXX',
  'AVGO', 'AMD', 'INTC', 'PLTR', 'ARM', 'ASML', 'ORCL', 'CRM', 'NFLX',
  'BRK-B', 'JPM', 'COST', 'KO', 'DIS', 'UBER', 'COIN', 'MSTR',
  'TLT', 'SGOV', 'BND', 'GLD', 'IBIT',
];

const CRYPTO_PAIRS = [
  { symbol: 'BTC', pair: 'BTCUSDT' },
  { symbol: 'ETH', pair: 'ETHUSDT' },
  { symbol: 'SOL', pair: 'SOLUSDT' },
  { symbol: 'BNB', pair: 'BNBUSDT' },
  { symbol: 'XRP', pair: 'XRPUSDT' },
  { symbol: 'DOGE', pair: 'DOGEUSDT' },
];

function parsePrice(raw) {
  if (raw == null) return null;
  const cleaned = String(raw).replace(/,/g, '').trim();
  const n = parseFloat(cleaned);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function fetchTwse(prices, names) {
  try {
    const res = await fetch('https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL', {
      headers: HEADERS,
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rows = await res.json();
    let count = 0;
    if (Array.isArray(rows)) {
      for (const r of rows) {
        const code = String(r.Code || '').trim().toUpperCase();
        const price = parsePrice(r.ClosingPrice);
        if (code && price !== null) {
          prices[code] = price;
          const name = String(r.Name || '').trim();
          if (name) names[name] = code;
          count++;
        }
      }
    }
    console.log(`[TWSE] Loaded ${count} listed stocks/ETFs`);
  } catch (err) {
    console.warn('[TWSE] Fetch failed:', err?.message || err);
  }
}

async function fetchTpex(prices, names) {
  try {
    const res = await fetch('https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes', {
      headers: HEADERS,
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rows = await res.json();
    let count = 0;
    if (Array.isArray(rows)) {
      for (const r of rows) {
        const code = String(r.SecuritiesCompanyCode || r.Code || '').trim().toUpperCase();
        const price = parsePrice(r.Close || r.ClosingPrice);
        if (code && price !== null) {
          if (!prices[code]) prices[code] = price;
          const name = String(r.CompanyName || r.Name || '').trim();
          if (name && !names[name]) names[name] = code;
          count++;
        }
      }
    }
    console.log(`[TPEx] Loaded ${count} OTC stocks/ETFs`);
  } catch (err) {
    console.warn('[TPEx] Fetch failed:', err?.message || err);
  }
}

async function fetchYahooSymbol(sym) {
  try {
    const res = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d`,
      { headers: HEADERS, signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) return null;
    const json = await res.json();
    const p = json?.chart?.result?.[0]?.meta?.regularMarketPrice;
    return parsePrice(p);
  } catch {
    return null;
  }
}

async function fetchUsStocks(prices) {
  // Also allow optional extra symbols from scripts/extra-us-symbols.json
  const extraPath = path.join(__dirname, 'extra-us-symbols.json');
  let extra = [];
  if (fs.existsSync(extraPath)) {
    try {
      extra = JSON.parse(fs.readFileSync(extraPath, 'utf8'));
    } catch {
      extra = [];
    }
  }
  const allSyms = Array.from(new Set([...US_SYMBOLS, ...extra].map((s) => String(s).trim().toUpperCase()).filter(Boolean)));

  // Fetch in batches of 8 to be polite to Yahoo Finance
  let count = 0;
  for (let i = 0; i < allSyms.length; i += 8) {
    const batch = allSyms.slice(i, i + 8);
    const results = await Promise.all(batch.map(async (sym) => [sym, await fetchYahooSymbol(sym)]));
    for (const [sym, price] of results) {
      if (price !== null) {
        prices[sym] = Number(price.toFixed(4));
        count++;
      }
    }
  }
  // Ensure 009816 (凱基台灣TOP50) is also checked via Yahoo if missing from TWSE/TPEx
  if (!prices['009816']) {
    const p = (await fetchYahooSymbol('009816.TW')) ?? (await fetchYahooSymbol('009816.TWO'));
    if (p !== null) prices['009816'] = p;
  }
  console.log(`[US/Yahoo] Loaded ${count} US stocks/ETFs`);
}

async function fetchCrypto(prices) {
  let count = 0;
  await Promise.all(
    CRYPTO_PAIRS.map(async ({ symbol, pair }) => {
      try {
        const res = await fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${pair}`, {
          headers: HEADERS,
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) return;
        const data = await res.json();
        const p = parsePrice(data?.price);
        if (p !== null) {
          prices[symbol] = Number(p.toFixed(4));
          count++;
        }
      } catch {
        // ignore
      }
    })
  );
  console.log(`[Binance] Loaded ${count} crypto prices`);
}

async function fetchFx() {
  const fx = { TWD: 1 };
  try {
    const res = await fetch('https://open.er-api.com/v6/latest/TWD', {
      headers: HEADERS,
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.result === 'success' && data?.rates) {
        for (const curr of ['USD', 'JPY', 'EUR', 'HKD', 'CNY', 'GBP']) {
          if (data.rates[curr] > 0) {
            fx[curr] = Number((1 / data.rates[curr]).toFixed(6));
          }
        }
      }
    }
  } catch (err) {
    console.warn('[FX] Fetch failed:', err?.message || err);
  }
  console.log('[FX] Loaded rates:', JSON.stringify(fx));
  return fx;
}

async function main() {
  const prices = {};
  const names = {};

  await Promise.all([fetchTwse(prices, names), fetchTpex(prices, names), fetchCrypto(prices)]);
  await fetchUsStocks(prices);
  const fx = await fetchFx();

  const payload = {
    updatedAt: new Date().toISOString(),
    count: Object.keys(prices).length,
    fx,
    prices,
    names,
  };

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(payload), 'utf8');
  console.log(`[DONE] Wrote ${payload.count} prices to ${OUTPUT_PATH} (${(fs.statSync(OUTPUT_PATH).size / 1024).toFixed(1)} KB)`);
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
