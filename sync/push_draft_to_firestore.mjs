/**
 * Push monthly auto-sync draft JSON to Firebase Firestore using the official Firebase JS SDK.
 * Reads credentials strictly from local sync/.env (gitignored).
 *
 * Usage:
 *   node sync/push_draft_to_firestore.mjs sync/output/2026-11-draft.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { initializeApp } from 'firebase/app';
import { getAuth, signInWithEmailAndPassword } from 'firebase/auth';
import { getFirestore, collection, getDocs, doc, setDoc } from 'firebase/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

dotenv.config({ path: path.join(__dirname, '.env') });

const draftPathArg = process.argv[2];
if (!draftPathArg) {
  console.error('Usage: node sync/push_draft_to_firestore.mjs <draft-json-path>');
  process.exit(1);
}
const draftPath = path.resolve(draftPathArg);
if (!fs.existsSync(draftPath)) {
  console.error(`Draft file not found: ${draftPath}`);
  process.exit(1);
}

function getCandidateCredentials() {
  const email = (process.env.WABI_EMAIL || '').trim();
  const password = (process.env.WABI_PASSWORD || '').trim();
  if (email && password) return [{ email, password }];

  const passcode = (process.env.WABI_PASSCODE || '').trim();
  if (!passcode) {
    throw new Error('Missing WABI_PASSCODE (or WABI_EMAIL + WABI_PASSWORD) in sync/.env');
  }
  const normalized = passcode.toUpperCase();
  const pw = normalized.length >= 6 ? normalized : normalized.padEnd(6, '0');
  if (normalized === 'TEST') return [{ email: 'test@wabibalance.local', password: pw }];
  return [
    { email: 'user@wabibalance.local', password: pw },
    { email: `${normalized.toLowerCase()}@wabibalance.local`, password: pw },
  ];
}

function toTimestampMs(val) {
  if (!val) return 0;
  if (typeof val.toDate === 'function') return val.toDate().getTime();
  const t = new Date(val).getTime();
  return Number.isNaN(t) ? 0 : t;
}

function toIsoDate(val) {
  const ms = toTimestampMs(val);
  if (!ms) return '';
  return new Date(ms).toISOString().slice(0, 10);
}

async function main() {
  const cfg = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'src', 'firebase-applet-config.json'), 'utf8')
  );
  const app = initializeApp(cfg);
  const auth = getAuth(app);
  const db = getFirestore(app, cfg.firestoreDatabaseId);

  let uid = '';
  let lastErr = null;
  for (const cand of getCandidateCredentials()) {
    try {
      const cred = await signInWithEmailAndPassword(auth, cand.email, cand.password);
      uid = cred.user.uid;
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!uid) {
    throw lastErr || new Error('Firebase sign-in failed');
  }
  console.log(`Signed in to Firebase (uid=${uid.slice(0, 8)}...)`);

  const draft = JSON.parse(fs.readFileSync(draftPath, 'utf8'));
  const draftItems = draft.items || {};

  // Read latest snapshot across assets, liabilities, investments for carryover
  const allDocs = [];
  for (const collName of ['assets', 'liabilities', 'investments']) {
    const snap = await getDocs(collection(db, `users/${uid}/${collName}`));
    snap.forEach((d) => {
      allDocs.push({ id: d.id, _collection: collName, ...d.data() });
    });
  }

  let carryoverCount = 0;
  if (allDocs.length > 0) {
    const maxTs = Math.max(...allDocs.map((it) => toTimestampMs(it.updatedAt)));
    const latestDateStr = new Date(maxTs).toISOString().slice(0, 10);

    // Build lookup by name and uppercase symbol for already-synced items
    const syncedByKey = new Map();
    for (const [k, v] of Object.entries(draftItems)) {
      syncedByKey.set(k.trim(), k);
      syncedByKey.set(k.trim().toUpperCase(), k);
    }

    for (const prev of allDocs) {
      if (toIsoDate(prev.updatedAt) !== latestDateStr) continue;
      const itemName = String(prev.name || '').trim();
      if (!itemName) continue;

      const symbolKey = prev.symbol ? String(prev.symbol).trim().toUpperCase() : '';
      const matchedKey =
        syncedByKey.get(itemName) ||
        syncedByKey.get(itemName.toUpperCase()) ||
        (symbolKey ? syncedByKey.get(symbolKey) : undefined);

      if (matchedKey) {
        const entry = draftItems[matchedKey];
        // Rename key to user's actual item name if matched via symbol (e.g. VOO -> Vanguard S&P 500 ETF)
        if (matchedKey !== itemName && !draftItems[itemName]) {
          entry.name = itemName;
          draftItems[itemName] = entry;
          delete draftItems[matchedKey];
        }
        if (entry.type === 'investment') {
          if (entry.avgCost == null && prev.avgCost != null) entry.avgCost = prev.avgCost;
          if (entry.marketPrice == null && prev.marketPrice != null) entry.marketPrice = prev.marketPrice;
        }
        if (prev.exchangeRate != null && entry.exchangeRate == null) {
          entry.exchangeRate = prev.exchangeRate;
        }
        continue;
      }

      const itemType =
        prev.type ||
        (prev._collection === 'investments'
          ? 'investment'
          : prev._collection === 'liabilities'
            ? 'liability'
            : 'asset');

      draftItems[itemName] = {
        name: itemName,
        bank: prev.bank || '其他',
        type: itemType,
        amount: prev.amount ?? null,
        shares: prev.shares ?? null,
        avgCost: prev.avgCost ?? null,
        marketPrice: prev.marketPrice ?? null,
        currency: prev.currency || 'TWD',
        exchangeRate: prev.exchangeRate ?? 1,
        status: 'carryover',
        source: `沿用上期 (${latestDateStr}，請手動確認)`,
        statementDate: latestDateStr,
        confidence: 'carryover',
      };
      carryoverCount++;
    }
  }

  draft.items = draftItems;
  draft.summary = {
    ...(draft.summary || {}),
    syncedCount: Object.values(draftItems).filter((i) => i.status === 'synced').length,
    carryoverCount,
  };

  // Sanitize undefined values before writing to Firestore
  const sanitized = JSON.parse(JSON.stringify(draft));
  await setDoc(doc(db, `users/${uid}/settings`, 'autoSyncDraft'), sanitized);
  fs.writeFileSync(draftPath, JSON.stringify(sanitized, null, 2), 'utf8');

  console.log(
    `[OK] Pushed autoSyncDraft to Firestore! (synced=${draft.summary.syncedCount}, carryover=${carryoverCount})`
  );
  process.exit(0);
}

main().catch((err) => {
  console.error('[ERROR] Firestore push failed:', err?.message || err);
  process.exit(1);
});
