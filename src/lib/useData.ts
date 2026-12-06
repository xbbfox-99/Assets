import React, { useState, useEffect } from 'react';
import { db, OperationType, handleFirestoreError } from './firebase';
import { collection, doc, query, where, onSnapshot, orderBy } from 'firebase/firestore';
import { useAuth } from './AuthContext';
import { Asset, Liability, Investment, Reminder, AutoSyncDraft } from '../types';
import { saveGeminiApiKey } from './screenshotParser';

export function useData() {
  const { user } = useAuth();
  const [assets, setAssets] = useState<Asset[]>([]);
  const [liabilities, setLiabilities] = useState<Liability[]>([]);
  const [investments, setInvestments] = useState<Investment[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [autoSyncDraft, setAutoSyncDraft] = useState<AutoSyncDraft | null>(null);
  const [cloudGeminiKey, setCloudGeminiKey] = useState<string>('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user) {
      setAssets([]);
      setLiabilities([]);
      setInvestments([]);
      setReminders([]);
      setAutoSyncDraft(null);
      setCloudGeminiKey('');
      setLoading(false);
      return;
    }

    setLoading(true);

    const assetQuery = query(collection(db, `users/${user.uid}/assets`), orderBy('updatedAt', 'desc'));
    const liabilityQuery = query(collection(db, `users/${user.uid}/liabilities`), orderBy('updatedAt', 'desc'));
    const investmentQuery = query(collection(db, `users/${user.uid}/investments`), orderBy('updatedAt', 'desc'));
    const reminderQuery = query(collection(db, `users/${user.uid}/reminders`));
    const draftDocRef = doc(db, `users/${user.uid}/settings`, 'autoSyncDraft');
    const prefsDocRef = doc(db, `users/${user.uid}/settings`, 'preferences');

    const handleError = (err: any, path: string) => {
      console.warn(`Firestore snapshot warning on ${path}:`, err?.message || err);
      // Do not crash the entire app if the client is temporarily offline or reconnecting
      if (err?.code === 'unavailable' || String(err?.message || '').includes('offline')) {
        return;
      }
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch (e) {
        console.error('Handled snapshot error:', e);
      }
    };

    const unsubAssets = onSnapshot(assetQuery, (snapshot) => {
      setAssets(snapshot.docs.map(doc => ({ id: doc.id, _collection: 'assets', ...doc.data() } as any)));
    }, (err) => handleError(err, `users/${user.uid}/assets`));

    const unsubLiabilities = onSnapshot(liabilityQuery, (snapshot) => {
      setLiabilities(snapshot.docs.map(doc => ({ id: doc.id, _collection: 'liabilities', ...doc.data() } as any)));
    }, (err) => handleError(err, `users/${user.uid}/liabilities`));

    const unsubInvestments = onSnapshot(investmentQuery, (snapshot) => {
      setInvestments(snapshot.docs.map(doc => ({ id: doc.id, _collection: 'investments', ...doc.data() } as any)));
    }, (err) => handleError(err, `users/${user.uid}/investments`));

    const unsubReminders = onSnapshot(reminderQuery, (snapshot) => {
      const sortedReminders = snapshot.docs
        .map(doc => ({ id: doc.id, ...doc.data() } as Reminder))
        .sort((a, b) => Number(a.day || 0) - Number(b.day || 0));
      setReminders(sortedReminders);
    }, (err) => handleError(err, `users/${user.uid}/reminders`));

    const unsubDraft = onSnapshot(draftDocRef, (snap) => {
      if (snap.exists()) {
        setAutoSyncDraft(snap.data() as AutoSyncDraft);
      } else {
        setAutoSyncDraft(null);
      }
    }, (err) => handleError(err, `users/${user.uid}/settings/autoSyncDraft`));

    const unsubPrefs = onSnapshot(prefsDocRef, (snap) => {
      const data = snap.exists() ? snap.data() : null;
      const key = data ? String(data.geminiApiKey || '').trim() : '';
      setCloudGeminiKey(key);
      if (data && 'geminiApiKey' in data) {
        saveGeminiApiKey(key);
      }
    }, (err) => handleError(err, `users/${user.uid}/settings/preferences`));

    setLoading(false);

    return () => {
      unsubAssets();
      unsubLiabilities();
      unsubInvestments();
      unsubReminders();
      unsubDraft();
      unsubPrefs();
    };
  }, [user]);

  return { assets, liabilities, investments, reminders, autoSyncDraft, cloudGeminiKey, loading };
}
