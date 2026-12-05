/**
 * Push monthly auto-sync draft JSON to Firebase Firestore using the official Firebase JS SDK.
 * Optionally commit the merged snapshot directly into assets/liabilities/investments with --commit.
 * Reads credentials strictly from local sync/.env (gitignored).
 *
 * Usage:
 *   node sync/push_draft_to_firestore.mjs sync/output/2026-11-draft.json
 *   node sync/push_draft_to_firestore.mjs sync/output/2026-12-draft.json --commit --date 2026-12-05
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { initializeApp } from 'firebase/app';
import { getAuth, signInWithEmailAndPassword } from 'firebase/auth';
import { getFirestore, collection, getDocs, addDoc, doc, setDoc, deleteDoc } from 'firebase/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

dotenv.config({ path: path.join(__dirname, '.env'), quiet: true });

const args = process.argv.slice(2);
const draftPathArg = args.find((a) => !a.startsWith('--'));
const shouldCommit = args.includes('--commit');
const dateFlagIdx = args.indexOf('--date');
const commitDateOverride = dateFlagIdx !== -1 ? args[dateFlagIdx + 1] : null;

if (!draftPathArg) {
  console.error('Usage: node sync/push_draft_to_firestore.mjs <draft-json-path> [--commit] [--date YYYY-MM-DD]');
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

  // Read latest snapshot across assets, liabilities, investments for schema + carryover
  const allDocs = [];
  for (const collName of ['assets', 'liabilities', 'investments']) {
    const snap = await getDocs(collection(db, `users/${uid}/${collName}`));
    snap.forEach((d) => {
      allDocs.push({ id: d.id, _collection: collName, ...d.data() });
    });
  }

  let carryoverCount = 0;
  const prevByName = new Map();

  if (allDocs.length > 0) {
    const maxTs = Math.max(...allDocs.map((it) => toTimestampMs(it.updatedAt)));
    const latestDateStr = new Date(maxTs).toISOString().slice(0, 10);

    const syncedByKey = new Map();
    for (const [k] of Object.entries(draftItems)) {
      syncedByKey.set(k.trim(), k);
      syncedByKey.set(k.trim().toUpperCase(), k);
    }

    for (const prev of allDocs) {
      if (toIsoDate(prev.updatedAt) !== latestDateStr) continue;
      const itemName = String(prev.name || '').trim();
      if (!itemName) continue;
      prevByName.set(itemName, prev);

      const symbolKey = prev.symbol ? String(prev.symbol).trim().toUpperCase() : '';
      const matchedKey =
        syncedByKey.get(itemName) ||
        syncedByKey.get(itemName.toUpperCase()) ||
        (symbolKey ? syncedByKey.get(symbolKey) : undefined);

      if (matchedKey) {
        const entry = draftItems[matchedKey];

        // Guard: do not overwrite non-zero Land Bank main account with 0-balance digital account
        if (
          itemName === '土地銀行台幣' &&
          Number(entry.amount) === 0 &&
          Number(prev.amount) > 0 &&
          String(entry.source || '').includes('數位存款')
        ) {
          draftItems[itemName] = {
            name: itemName,
            bank: prev.bank || '土地銀行',
            type: 'asset',
            category: prev.category || 'saving',
            amount: prev.amount,
            currency: prev.currency || 'TWD',
            exchangeRate: prev.exchangeRate ?? 1,
            status: 'carryover',
            source: `沿用上期 (${latestDateStr}，主帳戶電子對帳單不含餘額)`,
            statementDate: latestDateStr,
            confidence: 'carryover',
          };
          carryoverCount++;
          continue;
        }

        if (matchedKey !== itemName && !draftItems[itemName]) {
          entry.name = itemName;
          draftItems[itemName] = entry;
          delete draftItems[matchedKey];
        }
        entry.category = prev.category || entry.category;
        entry.bank = prev.bank || entry.bank;
        if (prev.symbol) entry.symbol = prev.symbol;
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
        category: prev.category || (itemType === 'investment' ? 'stock' : itemType === 'liability' ? 'loan' : 'saving'),
        symbol: prev.symbol || '',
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

  if (shouldCommit) {
    const commitDateStr = commitDateOverride || draft.targetDate || new Date().toISOString().slice(0, 10);
    const timestamp = new Date(commitDateStr);

    // Clean any pre-existing documents for this exact commit date so re-running never duplicates
    const existingSameDay = allDocs.filter((d) => toIsoDate(d.updatedAt) === commitDateStr);
    if (existingSameDay.length > 0) {
      await Promise.all(
        existingSameDay.map((d) => deleteDoc(doc(db, `users/${uid}/${d._collection}`, d.id)))
      );
      console.log(`Replaced ${existingSameDay.length} existing item(s) on ${commitDateStr}`);
    }

    let committedCount = 0;
    const writePromises = [];

    for (const item of Object.values(draftItems)) {
      const prev = prevByName.get(item.name);
      const itemType = item.type || prev?.type || 'asset';
      const category =
        item.category ||
        prev?.category ||
        (itemType === 'investment' ? 'stock' : itemType === 'liability' ? 'card' : 'saving');
      const bank = item.bank || prev?.bank || '其他';
      const currency = item.currency || prev?.currency || 'TWD';
      const exchangeRate = Number(item.exchangeRate ?? prev?.exchangeRate ?? 1) || 1;

      if (itemType === 'investment') {
        const shares = Number(item.shares ?? prev?.shares ?? 0);
        const marketPrice = Number(item.marketPrice ?? prev?.marketPrice ?? 0);
        const avgCost = Number(item.avgCost ?? prev?.avgCost ?? 0);
        if (!shares || !marketPrice) continue;
        const payload = {
          userId: uid,
          name: item.name,
          category,
          updatedAt: timestamp,
          type: 'investment',
          shares,
          marketPrice,
          avgCost,
          symbol: item.symbol || prev?.symbol || '',
          amount: shares * marketPrice,
          currency,
          exchangeRate,
          bank,
        };
        writePromises.push(addDoc(collection(db, `users/${uid}/investments`), payload));
        committedCount++;
      } else if (itemType === 'liability') {
        if (item.amount == null || Number.isNaN(Number(item.amount))) continue;
        const payload = {
          userId: uid,
          name: item.name,
          category,
          updatedAt: timestamp,
          type: 'liability',
          amount: Number(item.amount),
          bank,
        };
        writePromises.push(addDoc(collection(db, `users/${uid}/liabilities`), payload));
        committedCount++;
      } else {
        if (item.amount == null || Number.isNaN(Number(item.amount))) continue;
        const payload = {
          userId: uid,
          name: item.name,
          category,
          updatedAt: timestamp,
          type: 'asset',
          amount: Number(item.amount),
          bank,
          currency,
          exchangeRate,
        };
        writePromises.push(addDoc(collection(db, `users/${uid}/assets`), payload));
        committedCount++;
      }
    }

    await Promise.all(writePromises);
    draft.status = 'applied';
    draft.appliedAt = new Date().toISOString();
    draft.targetDate = commitDateStr;
    console.log(`[COMMITTED] Wrote ${committedCount} snapshot items for ${commitDateStr} to Firestore!`);
  }

  const sanitized = JSON.parse(JSON.stringify(draft));
  await setDoc(doc(db, `users/${uid}/settings`, 'autoSyncDraft'), sanitized);
  fs.writeFileSync(draftPath, JSON.stringify(sanitized, null, 2), 'utf8');

  console.log(
    `[OK] Synced autoSyncDraft to Firestore! (synced=${draft.summary.syncedCount}, carryover=${carryoverCount})`
  );
  process.exit(0);
}

main().catch((err) => {
  console.error('[ERROR] Firestore push failed:', err?.message || err);
  process.exit(1);
});
