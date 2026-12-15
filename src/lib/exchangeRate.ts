/**
 * Exchange rate service with per-currency-pair TTL cache.
 */

const CACHE_KEY = 'wabi_exchange_rates_v2';
const CACHE_DURATION = 1000 * 60 * 60; // 1 hour

interface PairCacheEntry {
  rate: number;
  timestamp: number;
}

type RateCacheMap = Record<string, PairCacheEntry>;

function readCache(): RateCacheMap {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeCache(map: RateCacheMap): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

export async function getExchangeRate(from: string, to: string = 'TWD'): Promise<number> {
  const src = from.trim().toUpperCase();
  const dst = to.trim().toUpperCase();
  if (src === dst) return 1;

  const pairKey = `${src}_${dst}`;

  try {
    const cache = readCache();
    const cachedEntry = cache[pairKey];
    if (cachedEntry && Date.now() - cachedEntry.timestamp < CACHE_DURATION && cachedEntry.rate > 0) {
      return cachedEntry.rate;
    }

    const response = await fetch(`https://open.er-api.com/v6/latest/${encodeURIComponent(src)}`);
    const data = await response.json();

    if (data.result === 'success' && data.rates?.[dst] > 0) {
      const rate = Number(data.rates[dst]);
      const updated = readCache();
      updated[pairKey] = { rate, timestamp: Date.now() };
      writeCache(updated);
      return rate;
    }
  } catch (error) {
    console.error('Failed to fetch exchange rate:', error);
  }

  // Fallbacks if API fails (to TWD)
  if (dst === 'TWD') {
    const fallbacks: Record<string, number> = {
      USD: 32.5,
      JPY: 0.21,
      EUR: 35.0,
      TWD: 1,
    };
    return fallbacks[src] || 1;
  }

  return 1;
}
