/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useMemo } from 'react';
import { AuthProvider, useAuth } from './lib/AuthContext';
import { useData } from './lib/useData';
import { Layout } from './components/Layout';
import { Dashboard } from './components/Dashboard';
import { EntryList } from './components/EntryList';
import { AddEntry } from './components/AddEntry';
import { BatchEntry } from './components/BatchEntry';
import { AssetAnalysis } from './components/AssetAnalysis';
import { Login } from './components/Login';
import { AnimatePresence } from 'motion/react';
import { User as UserIcon, Download, Eye, EyeOff, KeyRound, ShieldCheck } from 'lucide-react';
import { getSavedGeminiApiKey, saveGeminiApiKeyEverywhere } from './lib/screenshotParser';
import { db, logout, changePasscode } from './lib/firebase';
import { doc, deleteDoc } from 'firebase/firestore';

import { BatchHistoryList } from './components/BatchHistoryList';
import { Asset, Liability, Investment } from './types';
import { useToast } from './lib/ToastContext';

import { seedDemoData } from './lib/seed';

function AppContent() {
  const { user } = useAuth();
  const { toast, confirm } = useToast();
  const { assets, liabilities, investments, reminders, autoSyncDraft, cloudGeminiKey, loading } = useData();
  const [activeTab, setActiveTab] = useState('dashboard');
  const [showAdd, setShowAdd] = useState(false);
  const [editingItems, setEditingItems] = useState<(Asset | Liability | Investment)[] | null>(null);
  const [isClone, setIsClone] = useState(false);
  const [reviewingDraft, setReviewingDraft] = useState(false);
  const [addType, setAddType] = useState('asset');
  const [isDeleting, setIsDeleting] = useState(false);
  const [isSeeding, setIsSeeding] = useState(false);
  const [geminiKeyDraft, setGeminiKeyDraft] = useState('');
  const [hasGeminiKey, setHasGeminiKey] = useState<boolean>(() => Boolean(getSavedGeminiApiKey()));
  const [currentPasscode, setCurrentPasscode] = useState('');
  const [newPasscode, setNewPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [isUpdatingPasscode, setIsUpdatingPasscode] = useState(false);

  useEffect(() => {
    setHasGeminiKey(Boolean(cloudGeminiKey || getSavedGeminiApiKey()));
  }, [cloudGeminiKey]);
  const [hideBalances, setHideBalances] = useState<boolean>(() => {
    try {
      return localStorage.getItem('wabi_hide_balances') === 'true';
    } catch {
      return false;
    }
  });

  const togglePrivacy = () => {
    setHideBalances((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('wabi_hide_balances', String(next));
      } catch {}
      return next;
    });
  };

  const latestSnapshotItems = useMemo(() => {
    const all = [...assets, ...liabilities, ...investments];
    if (all.length === 0) return [];
    const getDateKey = (it: any) => {
      const d = it.updatedAt?.toDate ? it.updatedAt.toDate() : new Date(it.updatedAt);
      return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
    };
    const dates = all.map(getDateKey).filter(Boolean).sort((a, b) => b.localeCompare(a));
    if (dates.length === 0) return [];
    const latestKey = dates[0];
    return all.filter((it) => getDateKey(it) === latestKey);
  }, [assets, liabilities, investments]);

  const handleExportCsv = () => {
    const all = [...assets, ...liabilities, ...investments];
    if (all.length === 0) {
      toast.warning('無資料可匯出', '尚無任何歷史快照資料。');
      return;
    }
    const headers = ['結算日期', '類型', '機構', '項目名稱', '分類', '代號', '幣別', '匯率', '金額/原幣', '股數', '平均成本', '市價', '折合台幣'];
    const esc = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = all
      .map((item: any) => {
        const d = item.updatedAt?.toDate ? item.updatedAt.toDate() : new Date(item.updatedAt);
        const dateStr = Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
        const typeLabel = item.type === 'investment' ? '投資' : item.type === 'liability' ? '負債' : '資產';
        const rate = Number(item.exchangeRate || 1);
        const twdVal =
          item.type === 'investment'
            ? Number(item.shares || 0) * Number(item.marketPrice || 0) * rate
            : Number(item.amount || 0) * rate;
        return [
          dateStr,
          typeLabel,
          item.bank || '',
          item.name || '',
          item.category || '',
          item.symbol || '',
          item.currency || 'TWD',
          rate,
          item.type === 'investment' ? '' : item.amount ?? '',
          item.shares ?? '',
          item.avgCost ?? '',
          item.marketPrice ?? '',
          Math.round(twdVal),
        ].map(esc).join(',');
      })
      .sort()
      .reverse();

    const csv = '\uFEFF' + [headers.map(esc).join(','), ...rows].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `WabiBalance_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('已匯出 CSV 備份', `共匯出 ${all.length} 筆歷史紀錄（可直接用 Excel 開啟）。`);
  };

  const handleExportJson = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      assets,
      liabilities,
      investments,
      reminders,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `WabiBalance_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('已匯出 JSON 備份');
  };

  const isTestUser = user?.email?.startsWith('test@');

  const handleSeed = async () => {
    if (!user || isSeeding) return;
    setIsSeeding(true);
    try {
      await seedDemoData(user.uid);
      toast.success('已匯入範例資料');
    } catch (err) {
      console.error(err);
      toast.error('範例資料匯入失敗');
    } finally {
      setIsSeeding(false);
    }
  };

  useEffect(() => {
    if (isTestUser && !loading && assets.length === 0 && liabilities.length === 0 && !isSeeding) {
      handleSeed();
    }
  }, [isTestUser, loading, assets.length, liabilities.length, isSeeding]);

  if (!user) return <Login />;

  const handleDelete = async (id: string, path: string, skipConfirm = false) => {
    const doDelete = async () => {
      try {
        await deleteDoc(doc(db, `users/${user.uid}/${path}`, id));
        toast.success('已刪除該筆項目');
      } catch (err) {
        console.error(err);
        toast.error('刪除失敗', '請確認權限或稍後再試');
      }
    };

    if (skipConfirm) {
      await doDelete();
    } else {
      confirm({
        title: '確定刪除此項目？',
        message: '此項目移除後將自記錄中排除，確定要刪除嗎？',
        confirmLabel: '刪除',
        onConfirm: doDelete,
      });
    }
  };

  const handleDeleteBatch = async (items: (Asset | Liability | Investment)[]) => {
    if (!items.length || !user || isDeleting) return;

    // Use the first item's timestamp as the reference for the entire batch
    const firstItem = items[0];
    const timestamp = firstItem.updatedAt;
    const targetTime = timestamp.toDate ? timestamp.toDate().getTime() : new Date(timestamp).getTime();

    try {
      setIsDeleting(true);
      
      // Find ALL items in all three collections that match this exact timestamp
      const allBatchItemsToClean = [
        ...assets,
        ...liabilities,
        ...investments
      ].filter(item => {
        const itemTs = item.updatedAt.toDate ? item.updatedAt.toDate().getTime() : new Date(item.updatedAt).getTime();
        return Math.abs(itemTs - targetTime) < 10;
      });

      const deletePromises = allBatchItemsToClean.map(item => {
        let path = (item as any)._collection;
        if (!path) {
          if ('shares' in item) path = 'investments';
          else if (['loan', 'card', 'investment_payable'].includes((item as any).category)) path = 'liabilities';
          else path = 'assets';
        }
        return deleteDoc(doc(db, `users/${user.uid}/${path}`, item.id));
      });

      await Promise.all(deletePromises);
      toast.success('已刪除批次紀錄', '該期結算之所有明細已同步清除。');
    } catch (err) {
      console.error('Delete Batch Error:', err);
      toast.error('刪除失敗', '批次資料刪除時發生異常，請稍後再試。');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleDuplicateBatch = (items: (Asset | Liability | Investment)[]) => {
    // To duplicate, we strip IDs and change the date to today
    const duplicatedItems = items.map(item => ({
      ...item,
      id: "item-" + Math.random().toString(36).substr(2, 9),
      updatedAt: new Date()
    }));
    setEditingItems(duplicatedItems as any);
    setIsClone(true);
    setShowAdd(true);
  };

  const handlePlusClick = () => {
    setAddType(activeTab === 'liabilities' ? 'liability' : (activeTab === 'investments' || activeTab === 'analysis' ? 'investment' : 'asset'));
    setEditingItems(null);
    setIsClone(false);
    setReviewingDraft(false);
    setShowAdd(true);
  };

  const handleOpenAutoSyncDraft = () => {
    setEditingItems(null);
    setIsClone(false);
    setReviewingDraft(true);
    setShowAdd(true);
  };

  const renderContent = () => {
    switch (activeTab) {
      case 'dashboard':
        return (
          <Dashboard
            assets={assets}
            liabilities={liabilities}
            investments={investments}
            reminders={reminders}
            autoSyncDraft={autoSyncDraft}
            onReviewAutoSyncDraft={handleOpenAutoSyncDraft}
            hideBalances={hideBalances}
            onTogglePrivacy={togglePrivacy}
          />
        );
      case 'assets':
        const allHistoryItems = [...assets, ...liabilities, ...investments];
        return (
          <BatchHistoryList 
            title="資產歷史" 
            items={allHistoryItems} 
            type="asset" 
            hideBalances={hideBalances}
            onDeleteBatch={(items) => handleDeleteBatch(items)} 
            onEditBatch={(items) => {
              setEditingItems(items);
              setIsClone(false);
              setShowAdd(true);
            }}
            onDuplicateBatch={handleDuplicateBatch}
          />
        );
      case 'analysis':
        return (
          <AssetAnalysis
            assets={assets}
            liabilities={liabilities}
            investments={investments}
            hideBalances={hideBalances}
          />
        );
      case 'settings':
        return (
          <div className="space-y-12">
            <div className="space-y-1">
              <p className="text-[10px] text-wabi-stone uppercase tracking-[0.2em]">Preferences</p>
              <h2 className="text-3xl font-serif text-wabi-ink">個人設定</h2>
            </div>
            
            <div className="space-y-4">
              <div className="bg-wabi-paper p-6 rounded-2xl border border-wabi-accent/5 flex items-center gap-4">
                {user.photoURL ? (
                  <img src={user.photoURL} className="w-12 h-12 rounded-full border border-wabi-bg shadow-sm" alt="profile" />
                ) : (
                  <div className="w-12 h-12 rounded-full bg-wabi-bg flex items-center justify-center text-wabi-stone border border-wabi-accent/10 shadow-sm">
                    <UserIcon size={20} strokeWidth={1} />
                  </div>
                )}
                <div>
                  <p className="text-sm font-medium text-wabi-ink">{isTestUser ? '測試演示帳戶' : (user.displayName || '同步帳戶')}</p>
                  <p className="text-xs text-wabi-stone">{isTestUser ? '僅供演示使用' : '跨裝置同步進行中'}</p>
                </div>
              </div>

              {autoSyncDraft && (
                <div className="bg-wabi-paper p-5 rounded-2xl border border-wabi-accent/30 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-[10px] text-wabi-stone uppercase tracking-[0.2em]">Monthly Auto-Sync</p>
                      <p className="text-sm font-serif text-wabi-ink mt-0.5">
                        {autoSyncDraft.month} 對帳單同步紀錄
                      </p>
                    </div>
                    <span className={`px-2.5 py-1 rounded-full text-[10px] font-semibold ${
                      autoSyncDraft.status === 'pending_review'
                        ? 'bg-amber-50 text-amber-700 border border-amber-200'
                        : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    }`}>
                      {autoSyncDraft.status === 'pending_review' ? '待審核入帳' : '已入帳'}
                    </span>
                  </div>
                  <p className="text-[11px] text-wabi-stone">
                    上次同步時間：{new Date(autoSyncDraft.syncedAt).toLocaleString('zh-TW')}
                  </p>
                  {autoSyncDraft.reports && autoSyncDraft.reports.length > 0 && (
                    <div className="space-y-1.5 pt-2 border-t border-wabi-accent/20">
                      {autoSyncDraft.reports.map((rep) => (
                        <div key={rep.sourceKey} className="flex items-center justify-between text-[11px] gap-2">
                          <span className="text-wabi-ink truncate">{rep.sourceLabel}</span>
                          <span className={`shrink-0 text-[10px] ${
                            rep.status === 'ok' ? 'text-emerald-700' : 'text-amber-700'
                          }`}>
                            {rep.status === 'ok'
                              ? `已抓 ${rep.matchedItems?.length || 0} 項`
                              : rep.status === 'no_pdf'
                                ? '無附檔'
                                : '需確認'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  <button
                    onClick={handleOpenAutoSyncDraft}
                    className="w-full py-3 rounded-xl bg-wabi-ink text-wabi-bg text-[11px] font-medium tracking-widest"
                  >
                    {autoSyncDraft.status === 'pending_review' ? '立即檢視並入帳' : '重新檢視上次同步草稿'}
                  </button>
                </div>
              )}

              {/* Privacy & Data Backup Card */}
              <div className="bg-wabi-paper p-5 rounded-2xl border border-wabi-accent/30 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-[10px] text-wabi-stone uppercase tracking-[0.2em]">Privacy & Backup</p>
                    <p className="text-sm font-serif text-wabi-ink mt-0.5">隱私模式與資料備份</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={togglePrivacy}
                  className="w-full py-3 px-4 rounded-xl bg-wabi-bg text-wabi-ink border border-wabi-accent/30 text-xs flex items-center justify-between hover:bg-wabi-accent/15 transition-colors"
                >
                  <span className="flex items-center gap-2">
                    {hideBalances ? <EyeOff size={14} /> : <Eye size={14} />}
                    <span>隱私遮蔽模式（隱藏所有金額）</span>
                  </span>
                  <span className="text-[10px] font-bold text-wabi-stone">{hideBalances ? '已開啟' : '已關閉'}</span>
                </button>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={handleExportCsv}
                    className="py-3 px-3 rounded-xl bg-wabi-ink text-wabi-bg text-[11px] font-medium flex items-center justify-center gap-1.5 hover:opacity-90 transition-opacity"
                  >
                    <Download size={13} />
                    <span>匯出 Excel (CSV)</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportJson}
                    className="py-3 px-3 rounded-xl bg-wabi-bg text-wabi-ink border border-wabi-accent/40 text-[11px] font-medium flex items-center justify-center gap-1.5 hover:bg-wabi-accent/15 transition-colors"
                  >
                    <Download size={13} />
                    <span>匯出 JSON 備份</span>
                  </button>
                </div>
              </div>

              {/* Gemini Vision API Key Card (Cloud-Synced) */}
              <div className="bg-wabi-paper p-5 rounded-2xl border border-wabi-accent/30 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-[10px] text-wabi-stone uppercase tracking-[0.2em]">Screenshot AI</p>
                    <p className="text-sm font-serif text-wabi-ink mt-0.5">截圖辨識 Gemini 金鑰</p>
                  </div>
                  <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-semibold ${
                    hasGeminiKey
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-wabi-bg text-wabi-stone border border-wabi-accent/30'
                  }`}>
                    {hasGeminiKey ? '已設定' : '未設定'}
                  </span>
                </div>
                <p className="text-[11px] text-wabi-stone leading-relaxed">
                  存於您的私人雲端帳戶設定中（僅登入本人帳號可讀取），所有手機與電腦都會自動同步，只需貼上一次即可使用「📷 截圖填入」。
                </p>
                <div className="flex gap-2">
                  <input
                    type="password"
                    placeholder={hasGeminiKey ? '輸入新金鑰覆蓋（或留空清除）' : '貼上免費 Gemini API Key'}
                    value={geminiKeyDraft}
                    onChange={(e) => setGeminiKeyDraft(e.target.value)}
                    className="flex-1 bg-wabi-bg px-3 py-2 rounded-xl text-xs text-wabi-ink border border-wabi-accent/30 outline-none font-mono"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      await saveGeminiApiKeyEverywhere(user.uid, geminiKeyDraft);
                      const nowHas = Boolean(getSavedGeminiApiKey());
                      setHasGeminiKey(nowHas);
                      setGeminiKeyDraft('');
                      toast.success(nowHas ? '已雲端同步 Gemini 金鑰（跨裝置通用）' : '已清除 Gemini 金鑰');
                    }}
                    className="px-3.5 py-2 rounded-xl bg-wabi-ink text-wabi-bg text-[11px] font-medium flex items-center gap-1 shrink-0"
                  >
                    <KeyRound size={12} />
                    <span>{geminiKeyDraft.trim() ? '儲存' : '清除'}</span>
                  </button>
                </div>
              </div>

              {/* Change Login Passcode Card */}
              {!isTestUser && (
                <div className="bg-wabi-paper p-5 rounded-2xl border border-wabi-accent/30 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-[10px] text-wabi-stone uppercase tracking-[0.2em]">Account Security</p>
                      <p className="text-sm font-serif text-wabi-ink mt-0.5">更換登入密碼</p>
                    </div>
                    <ShieldCheck size={16} className="text-wabi-stone" />
                  </div>
                  <p className="text-[11px] text-wabi-stone leading-relaxed">
                    建議更換為 8 碼以上的英數字組合（不分大小寫），更換後所有既有資產紀錄都會完整保留。
                  </p>
                  <div className="space-y-2">
                    <input
                      type="password"
                      placeholder="目前的登入密碼"
                      value={currentPasscode}
                      onChange={(e) => setCurrentPasscode(e.target.value)}
                      className="w-full bg-wabi-bg px-3 py-2 rounded-xl text-xs text-wabi-ink border border-wabi-accent/30 outline-none font-mono"
                    />
                    <input
                      type="password"
                      placeholder="新密碼（至少 8 碼英數字）"
                      value={newPasscode}
                      onChange={(e) => setNewPasscode(e.target.value)}
                      className="w-full bg-wabi-bg px-3 py-2 rounded-xl text-xs text-wabi-ink border border-wabi-accent/30 outline-none font-mono"
                    />
                    <input
                      type="password"
                      placeholder="再次輸入新密碼確認"
                      value={confirmPasscode}
                      onChange={(e) => setConfirmPasscode(e.target.value)}
                      className="w-full bg-wabi-bg px-3 py-2 rounded-xl text-xs text-wabi-ink border border-wabi-accent/30 outline-none font-mono"
                    />
                    <button
                      type="button"
                      disabled={isUpdatingPasscode || !currentPasscode.trim() || !newPasscode.trim()}
                      onClick={async () => {
                        if (newPasscode.trim().toUpperCase() !== confirmPasscode.trim().toUpperCase()) {
                          toast.warning('兩次輸入的新密碼不一致');
                          return;
                        }
                        setIsUpdatingPasscode(true);
                        try {
                          await changePasscode(currentPasscode, newPasscode);
                          setCurrentPasscode('');
                          setNewPasscode('');
                          setConfirmPasscode('');
                          toast.success('登入密碼已更新', '下次登入與每月自動同步請使用新密碼。');
                        } catch (err: any) {
                          const code = err?.code || '';
                          if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
                            toast.error('目前密碼不正確', '請確認您輸入的舊密碼是否正確。');
                          } else {
                            toast.error('更換密碼失敗', err?.message || '請稍後再試');
                          }
                        } finally {
                          setIsUpdatingPasscode(false);
                        }
                      }}
                      className="w-full py-2.5 rounded-xl bg-wabi-ink text-wabi-bg text-[11px] font-medium tracking-widest disabled:opacity-40 transition-opacity"
                    >
                      {isUpdatingPasscode ? '更新中...' : '確認更換密碼'}
                    </button>
                  </div>
                </div>
              )}

              {isTestUser && (
                <button 
                  onClick={handleSeed}
                  disabled={isSeeding}
                  className="w-full py-4 bg-wabi-accent/5 text-wabi-ink text-[10px] font-sans uppercase tracking-[0.2em] rounded-2xl border border-wabi-accent/10 hover:bg-wabi-accent/10 transition-colors"
                >
                  {isSeeding ? '正在生成...' : '生成示範歷史資料 (Demo Data)'}
                </button>
              )}

              <button 
                onClick={logout}
                className="w-full py-4 text-sm text-red-500 font-sans uppercase tracking-widest"
              >
                登出帳戶 Logout
              </button>
            </div>
          </div>
        );
      default:
        return null;
    }
  };

  return (
    <>
      <Layout activeTab={activeTab} setActiveTab={setActiveTab} onPlusClick={handlePlusClick}>
        {renderContent()}
      </Layout>

      <AnimatePresence>
        {showAdd && (
          <BatchEntry 
            initialItems={editingItems || undefined}
            isClone={isClone}
            autoSyncDraft={reviewingDraft ? autoSyncDraft : null}
            latestSnapshotItems={latestSnapshotItems}
            onClose={() => {
              setShowAdd(false);
              setEditingItems(null);
              setIsClone(false);
              setReviewingDraft(false);
            }} 
          />
        )}
      </AnimatePresence>
    </>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
}
