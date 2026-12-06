import React, { useMemo, useState } from 'react';
import { Asset, Liability, Investment, Reminder, AutoSyncDraft } from '../types';
import { motion, AnimatePresence } from 'motion/react';
import {
  TrendingUp,
  TrendingDown,
  Clock,
  Check,
  Square,
  Sparkles,
  ArrowRight,
  Eye,
  EyeOff,
  ChevronDown,
  ChevronUp,
  Plus,
  Trash2,
  X,
  CalendarClock,
  Landmark,
} from 'lucide-react';
import { collection, addDoc, deleteDoc, doc } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { useAuth } from '../lib/AuthContext';
import { useToast } from '../lib/ToastContext';

interface DashboardProps {
  assets: Asset[];
  liabilities: Liability[];
  investments: Investment[];
  reminders: Reminder[];
  autoSyncDraft?: AutoSyncDraft | null;
  onReviewAutoSyncDraft?: () => void;
  hideBalances?: boolean;
  onTogglePrivacy?: () => void;
}

interface DiffEntry {
  name: string;
  bank: string;
  isLiability: boolean;
  prevTwd: number;
  currTwd: number;
  netImpact: number;
}

const DEFAULT_LOAN_ORIGINS: Record<string, number> = {
  '兆豐貸款': 1000000,
};

const PRESET_REMINDERS = [
  { name: '土地銀行貸款本息', day: '6', note: '約每月 5～7 日網銀繳納' },
  { name: '永豐信用卡自動扣繳', day: '7', note: '每月 22～24 日出帳，次月 7 日前後扣款' },
  { name: '每月對帳單自動同步', day: '16', note: '自動抓取上旬銀行與信用卡對帳單' },
  { name: '台新信用卡自動扣繳', day: '23', note: '每月 9～12 日出帳，約 23 日扣款' },
  { name: '兆豐貸款期付金', day: '28', note: '每月約 28 日自帳戶扣繳' },
];

function getItemTimestampMs(item: { updatedAt?: any }): number {
  if (!item?.updatedAt) return 0;
  const d = item.updatedAt?.toDate ? item.updatedAt.toDate() : new Date(item.updatedAt);
  const ms = d.getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

function getDateKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function getDaysUntilDayOfMonth(dayStr: string): number | null {
  const dayNum = parseInt(String(dayStr).replace(/[^\d]/g, ''), 10);
  if (Number.isNaN(dayNum) || dayNum < 1 || dayNum > 31) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const thisMonthLast = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  let target = new Date(now.getFullYear(), now.getMonth(), Math.min(dayNum, thisMonthLast));
  if (target < today) {
    const nextMonthLast = new Date(now.getFullYear(), now.getMonth() + 2, 0).getDate();
    target = new Date(now.getFullYear(), now.getMonth() + 1, Math.min(dayNum, nextMonthLast));
  }
  return Math.round((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

export const Dashboard: React.FC<DashboardProps> = ({
  assets,
  liabilities,
  investments,
  reminders,
  autoSyncDraft,
  onReviewAutoSyncDraft,
  hideBalances = false,
  onTogglePrivacy,
}) => {
  const { user } = useAuth();
  const { toast } = useToast();
  const [includeCSC, setIncludeCSC] = useState(true);
  const [showDiff, setShowDiff] = useState(false);
  const [showReminderManager, setShowReminderManager] = useState(false);
  const [newRemName, setNewRemName] = useState('');
  const [newRemDay, setNewRemDay] = useState('');
  const [newRemNote, setNewRemNote] = useState('');
  const [savingRem, setSavingRem] = useState(false);

  const [loanOriginOverrides, setLoanOriginOverrides] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem('wabi_loan_origins') || '{}');
    } catch {
      return {};
    }
  });
  const [editingLoanName, setEditingLoanName] = useState<string | null>(null);
  const [editingLoanVal, setEditingLoanVal] = useState('');

  const filterCsc = <T extends { name?: string; bank?: string }>(list: T[]): T[] => {
    if (includeCSC) return list;
    return list.filter((i) => !((i.name || '').includes('中鋼') || (i.bank || '').includes('中鋼')));
  };

  // Group snapshots by date key (YYYY-MM-DD) so we have both latest & previous snapshot
  const snapshots = useMemo(() => {
    const all = [...assets, ...liabilities, ...investments];
    const dateSet = new Set<string>();
    all.forEach((it) => {
      const ms = getItemTimestampMs(it);
      if (ms) dateSet.add(getDateKey(ms));
    });
    const sortedDates = Array.from(dateSet).sort((a, b) => b.localeCompare(a));

    const buildSlice = (dateKey: string | undefined) => {
      if (!dateKey) {
        return { dateKey: null as string | null, assets: [] as Asset[], liabilities: [] as Liability[], investments: [] as Investment[] };
      }
      const match = (it: any) => {
        const ms = getItemTimestampMs(it);
        return ms > 0 && getDateKey(ms) === dateKey;
      };
      return {
        dateKey,
        assets: filterCsc(assets.filter(match)),
        liabilities: filterCsc(liabilities.filter(match)),
        investments: filterCsc(investments.filter(match)),
      };
    };

    return {
      latest: buildSlice(sortedDates[0]),
      previous: buildSlice(sortedDates[1]),
      allDates: sortedDates,
    };
  }, [assets, liabilities, investments, includeCSC]);

  const calcTotals = (slice: { assets: Asset[]; liabilities: Liability[]; investments: Investment[] }) => {
    const totalAssets = slice.assets.reduce((sum, item) => sum + item.amount * (item.exchangeRate || 1), 0);
    const totalInvestments = slice.investments.reduce(
      (sum, item) => sum + item.marketPrice * (item.shares || 1) * ((item as any).exchangeRate || 1),
      0
    );
    const totalLiabilities = slice.liabilities.reduce((sum, item) => sum + item.amount, 0);
    const netWorth = totalAssets + totalInvestments - totalLiabilities;
    return { totalAssets, totalInvestments, totalLiabilities, netWorth };
  };

  const currTotals = calcTotals(snapshots.latest);
  const prevTotals = snapshots.previous.dateKey ? calcTotals(snapshots.previous) : null;

  const { totalAssets, totalInvestments, totalLiabilities, netWorth } = currTotals;
  const availableCash = totalAssets;

  const netWorthDelta = prevTotals ? netWorth - prevTotals.netWorth : null;
  const netWorthDeltaPct =
    prevTotals && Math.abs(prevTotals.netWorth) > 0
      ? ((netWorth - prevTotals.netWorth) / Math.abs(prevTotals.netWorth)) * 100
      : null;

  // Per-item MoM diff list
  const diffEntries = useMemo<DiffEntry[]>(() => {
    if (!snapshots.previous.dateKey) return [];
    const mapSlice = (slice: typeof snapshots.latest) => {
      const m = new Map<string, { name: string; bank: string; isLiability: boolean; twd: number }>();
      slice.assets.forEach((a) => {
        m.set(a.name.trim(), { name: a.name.trim(), bank: a.bank || '', isLiability: false, twd: a.amount * (a.exchangeRate || 1) });
      });
      slice.investments.forEach((inv) => {
        m.set(inv.name.trim(), {
          name: inv.name.trim(),
          bank: (inv as any).bank || '投資',
          isLiability: false,
          twd: inv.marketPrice * (inv.shares || 1) * ((inv as any).exchangeRate || 1),
        });
      });
      slice.liabilities.forEach((l) => {
        m.set(l.name.trim(), { name: l.name.trim(), bank: (l as any).bank || '', isLiability: true, twd: l.amount });
      });
      return m;
    };

    const currMap = mapSlice(snapshots.latest);
    const prevMap = mapSlice(snapshots.previous);
    const allNames = new Set([...currMap.keys(), ...prevMap.keys()]);
    const diffs: DiffEntry[] = [];

    allNames.forEach((name) => {
      const c = currMap.get(name);
      const p = prevMap.get(name);
      const currTwd = c?.twd ?? 0;
      const prevTwd = p?.twd ?? 0;
      const isLiability = c?.isLiability ?? p?.isLiability ?? false;
      const netImpact = isLiability ? prevTwd - currTwd : currTwd - prevTwd;
      if (Math.abs(netImpact) >= 1) {
        diffs.push({
          name,
          bank: c?.bank || p?.bank || '',
          isLiability,
          prevTwd,
          currTwd,
          netImpact,
        });
      }
    });

    return diffs.sort((a, b) => Math.abs(b.netImpact) - Math.abs(a.netImpact));
  }, [snapshots]);

  // Loan progress computation
  const loanProgressList = useMemo(() => {
    const activeLoans = snapshots.latest.liabilities.filter((l) => l.category === 'loan' && l.amount > 0);
    return activeLoans.map((loan) => {
      const historyForLoan = liabilities
        .filter((l) => l.name.trim() === loan.name.trim() && l.amount > 0)
        .map((l) => ({ ms: getItemTimestampMs(l), amount: l.amount }))
        .filter((x) => x.ms > 0)
        .sort((a, b) => a.ms - b.ms);

      const maxSeen = historyForLoan.reduce((mx, x) => Math.max(mx, x.amount), loan.amount);
      const originalAmount =
        loanOriginOverrides[loan.name] ||
        DEFAULT_LOAN_ORIGINS[loan.name] ||
        Math.max(maxSeen, loan.amount);

      const paidAmount = Math.max(0, originalAmount - loan.amount);
      const paidPct = originalAmount > 0 ? Math.min(100, (paidAmount / originalAmount) * 100) : 0;

      // Estimate monthly principal paydown speed from earliest to latest record
      let estMonthsLeft: number | null = null;
      let monthlyPaydown: number | null = null;
      if (historyForLoan.length >= 2) {
        const first = historyForLoan[0];
        const last = historyForLoan[historyForLoan.length - 1];
        const monthsElapsed = (last.ms - first.ms) / (1000 * 60 * 60 * 24 * 30.4375);
        const reduced = first.amount - last.amount;
        if (monthsElapsed >= 0.5 && reduced > 0) {
          monthlyPaydown = reduced / monthsElapsed;
          estMonthsLeft = Math.ceil(loan.amount / monthlyPaydown);
        }
      }

      return {
        name: loan.name,
        remaining: loan.amount,
        originalAmount,
        paidAmount,
        paidPct,
        monthlyPaydown,
        estMonthsLeft,
      };
    });
  }, [snapshots.latest.liabilities, liabilities, loanOriginOverrides]);

  const sortedReminders = useMemo(() => {
    return [...reminders]
      .map((r) => ({ ...r, daysLeft: getDaysUntilDayOfMonth(r.day) }))
      .sort((a, b) => (a.daysLeft ?? 999) - (b.daysLeft ?? 999));
  }, [reminders]);

  const formatCurrency = (amt: number, signed = false) => {
    if (hideBalances) return '•••••';
    const formatted = new Intl.NumberFormat('zh-TW', {
      style: 'currency',
      currency: 'TWD',
      maximumFractionDigits: 0,
    }).format(Math.abs(amt));
    if (signed) {
      return `${amt >= 0 ? '+' : '-'}${formatted}`;
    }
    return amt < 0 ? `-${formatted}` : formatted;
  };

  const handleAddReminder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !newRemName.trim() || !newRemDay.trim() || savingRem) return;
    const dayNum = parseInt(newRemDay, 10);
    if (Number.isNaN(dayNum) || dayNum < 1 || dayNum > 31) {
      toast.warning('日期格式錯誤', '請輸入 1 到 31 之間的日期數字');
      return;
    }
    setSavingRem(true);
    try {
      await addDoc(collection(db, `users/${user.uid}/reminders`), {
        userId: user.uid,
        name: newRemName.trim(),
        day: String(dayNum),
        note: newRemNote.trim(),
      });
      setNewRemName('');
      setNewRemDay('');
      setNewRemNote('');
      toast.success('已新增帳單提醒');
    } catch (err) {
      console.error(err);
      toast.error('新增失敗', '無法儲存提醒，請稍後再試');
    } finally {
      setSavingRem(false);
    }
  };

  const handleImportPresetReminders = async () => {
    if (!user || savingRem) return;
    setSavingRem(true);
    try {
      await Promise.all(
        PRESET_REMINDERS.map((r) =>
          addDoc(collection(db, `users/${user.uid}/reminders`), {
            userId: user.uid,
            name: r.name,
            day: r.day,
            note: r.note,
          })
        )
      );
      toast.success('已匯入常用扣款提醒', '共加入 5 筆銀行扣款與對帳日提醒。');
    } catch (err) {
      console.error(err);
      toast.error('匯入失敗');
    } finally {
      setSavingRem(false);
    }
  };

  const handleDeleteReminder = async (id: string) => {
    if (!user) return;
    try {
      await deleteDoc(doc(db, `users/${user.uid}/reminders`, id));
      toast.success('已移除提醒');
    } catch (err) {
      console.error(err);
      toast.error('刪除失敗');
    }
  };

  const saveLoanOrigin = (name: string) => {
    const val = Number(editingLoanVal);
    if (!Number.isNaN(val) && val > 0) {
      const next = { ...loanOriginOverrides, [name]: val };
      setLoanOriginOverrides(next);
      localStorage.setItem('wabi_loan_origins', JSON.stringify(next));
    }
    setEditingLoanName(null);
  };

  const grossTotal = totalAssets + totalInvestments;
  const investmentRatio = grossTotal > 0 ? (totalInvestments / grossTotal) * 100 : 0;
  const debtRatio = grossTotal > 0 ? (totalLiabilities / grossTotal) * 100 : 0;
  const cashRatio = grossTotal > 0 ? (availableCash / grossTotal) * 100 : 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <p className="text-[10px] text-wabi-stone uppercase tracking-[0.2em]">Current Balance</p>
            {snapshots.latest.dateKey && (
              <div className="flex items-center gap-1.5 px-2 py-0.5 bg-wabi-paper rounded-full border border-wabi-accent/40">
                <Clock size={8} className="text-wabi-stone" />
                <span className="text-[8px] font-bold text-wabi-stone uppercase tracking-widest">
                  {snapshots.latest.dateKey.slice(5).replace('-', '/')}
                </span>
              </div>
            )}
          </div>
          <h2 className="text-2xl font-serif text-wabi-ink">財務概覽</h2>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {onTogglePrivacy && (
            <button
              type="button"
              onClick={onTogglePrivacy}
              className={`p-2 rounded-full border transition-all ${
                hideBalances
                  ? 'bg-wabi-ink text-wabi-bg border-wabi-ink'
                  : 'bg-wabi-paper text-wabi-stone border-wabi-accent/50 hover:text-wabi-ink'
              }`}
              title={hideBalances ? '顯示金額' : '隱藏金額（隱私模式）'}
            >
              {hideBalances ? <EyeOff size={13} /> : <Eye size={13} />}
            </button>
          )}
          <button
            type="button"
            onClick={() => setIncludeCSC(!includeCSC)}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-full border transition-all ${
              includeCSC
                ? 'bg-wabi-accent/40 border-wabi-accent text-wabi-ink font-semibold'
                : 'bg-wabi-paper border-wabi-accent/60 text-wabi-stone hover:border-wabi-accent'
            }`}
          >
            <span className="text-[10px] font-medium tracking-wider">計入中鋼信託</span>
            {includeCSC ? <Check size={12} strokeWidth={3} /> : <Square size={12} strokeWidth={2} />}
          </button>
        </div>
      </div>

      {/* Monthly Auto-Sync Statement Banner */}
      {autoSyncDraft && autoSyncDraft.status === 'pending_review' && onReviewAutoSyncDraft && (
        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-wabi-paper p-4 rounded-2xl border border-wabi-ink/20 shadow-sm flex items-center justify-between gap-3"
        >
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-1.5 text-[10px] text-wabi-ink font-semibold uppercase tracking-widest">
              <Sparkles size={12} className="text-wabi-up shrink-0" />
              <span>{autoSyncDraft.month} 對帳單草稿已同步</span>
            </div>
            <p className="text-[11px] text-wabi-stone leading-relaxed">
              已自動抓取{' '}
              {autoSyncDraft.summary?.syncedCount ??
                (Object.values(autoSyncDraft.items || {}) as { status?: string }[]).filter((i) => i.status === 'synced')
                  .length}{' '}
              筆
              {(autoSyncDraft.summary?.carryoverCount ?? 0) > 0 &&
                `・待手動確認 ${autoSyncDraft.summary?.carryoverCount} 筆`}
            </p>
          </div>
          <button
            type="button"
            onClick={onReviewAutoSyncDraft}
            className="shrink-0 px-3.5 py-2 rounded-full bg-wabi-ink text-wabi-bg text-[10px] font-bold tracking-wider flex items-center gap-1 hover:opacity-90 transition-opacity"
          >
            <span>檢視入帳</span>
            <ArrowRight size={12} />
          </button>
        </motion.div>
      )}

      {/* Main Net Worth Card + MoM Delta */}
      <motion.div
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        className="bg-wabi-paper p-5 rounded-3xl border border-wabi-accent/45 shadow-sm space-y-4"
      >
        <div className="flex justify-between items-start gap-2">
          <div className="space-y-1">
            <p className="text-[10px] text-wabi-stone uppercase tracking-widest">Net Worth / 淨資產</p>
            <p className="text-3xl font-serif text-wabi-ink tabular-nums">{formatCurrency(netWorth)}</p>
            {netWorthDelta !== null && netWorthDeltaPct !== null && (
              <button
                type="button"
                onClick={() => setShowDiff(!showDiff)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-semibold border transition-all ${
                  netWorthDelta >= 0
                    ? 'bg-wabi-up/10 text-wabi-up border-wabi-up/25'
                    : 'bg-wabi-down/10 text-wabi-down border-wabi-down/25'
                }`}
              >
                {netWorthDelta >= 0 ? <TrendingUp size={10} /> : <TrendingDown size={10} />}
                <span className="tabular-nums">
                  較上期 {formatCurrency(netWorthDelta, true)} ({netWorthDeltaPct >= 0 ? '+' : ''}
                  {netWorthDeltaPct.toFixed(1)}%)
                </span>
                {showDiff ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
              </button>
            )}
          </div>
          <div className="text-right space-y-0.5 shrink-0">
            <p className="text-[9px] text-wabi-stone uppercase tracking-widest">Available Cash</p>
            <p className="text-sm font-medium text-wabi-ink tabular-nums">{formatCurrency(availableCash)}</p>
          </div>
        </div>

        {/* Collapsible MoM Item Diff */}
        <AnimatePresence>
          {showDiff && diffEntries.length > 0 && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="overflow-hidden"
            >
              <div className="pt-3 pb-1 border-t border-wabi-accent/25 space-y-2">
                <div className="flex items-center justify-between text-[9px] text-wabi-stone uppercase tracking-widest">
                  <span>較上期 ({snapshots.previous.dateKey?.slice(5).replace('-', '/')}) 變動明細</span>
                  <span>對淨資產影響</span>
                </div>
                <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
                  {diffEntries.map((d) => (
                    <div
                      key={d.name}
                      className="flex items-center justify-between text-[11px] py-1 border-b border-wabi-bg last:border-0"
                    >
                      <div className="min-w-0">
                        <span className="text-wabi-ink font-medium">{d.name}</span>
                        {d.bank && <span className="ml-1.5 text-[9px] text-wabi-stone">{d.bank}</span>}
                      </div>
                      <span
                        className={`font-semibold tabular-nums shrink-0 ${
                          d.netImpact >= 0 ? 'text-wabi-up' : 'text-wabi-down'
                        }`}
                      >
                        {formatCurrency(d.netImpact, true)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="pt-4 border-t border-wabi-accent/40 flex justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-[10px] text-wabi-stone uppercase tracking-widest">
              <TrendingUp size={10} className="text-wabi-up" />
              <span>Assets</span>
            </div>
            <p className="text-sm font-medium text-wabi-ink tabular-nums">{formatCurrency(grossTotal)}</p>
          </div>
          <div className="space-y-1 text-right">
            <div className="flex items-center justify-end gap-1.5 text-[10px] text-wabi-stone uppercase tracking-widest">
              <TrendingDown size={10} className="text-wabi-down" />
              <span>Liabilities</span>
            </div>
            <p className="text-sm font-medium text-wabi-ink tabular-nums">{formatCurrency(totalLiabilities)}</p>
          </div>
        </div>
      </motion.div>

      {/* Insights Section */}
      <div className="space-y-3">
        <h3 className="text-xs font-serif text-wabi-ink px-1">財務分析 Insights</h3>
        <div className="grid grid-cols-3 gap-3">
          <div className="bg-wabi-paper p-3 rounded-2xl border border-wabi-accent/40 space-y-1.5">
            <p className="text-[8px] text-wabi-stone uppercase tracking-wider font-semibold">現金比率</p>
            <p className="text-sm font-medium text-wabi-ink tabular-nums">{cashRatio.toFixed(1)}%</p>
            <div className="w-full h-1 bg-wabi-accent/40 rounded-full overflow-hidden">
              <div className="h-full bg-wabi-up" style={{ width: `${Math.min(cashRatio, 100)}%` }} />
            </div>
          </div>
          <div className="bg-wabi-paper p-3 rounded-2xl border border-wabi-accent/40 space-y-1.5">
            <p className="text-[8px] text-wabi-stone uppercase tracking-wider font-semibold">投資比率</p>
            <p className="text-sm font-medium text-wabi-ink tabular-nums">{investmentRatio.toFixed(1)}%</p>
            <div className="w-full h-1 bg-wabi-accent/40 rounded-full overflow-hidden">
              <div className="h-full bg-wabi-ink/80" style={{ width: `${Math.min(investmentRatio, 100)}%` }} />
            </div>
          </div>
          <div className="bg-wabi-paper p-3 rounded-2xl border border-wabi-accent/40 space-y-1.5">
            <p className="text-[8px] text-wabi-stone uppercase tracking-wider font-semibold">負債比率</p>
            <p className="text-sm font-medium text-wabi-ink tabular-nums">{debtRatio.toFixed(1)}%</p>
            <div className="w-full h-1 bg-wabi-accent/40 rounded-full overflow-hidden">
              <div className="h-full bg-wabi-down" style={{ width: `${Math.min(debtRatio, 100)}%` }} />
            </div>
          </div>
        </div>
      </div>

      {/* Loan Payoff Progress */}
      {loanProgressList.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-xs font-serif text-wabi-ink px-1">減債進度 Debt Payoff</h3>
          <div className="space-y-2.5">
            {loanProgressList.map((loan) => (
              <div
                key={loan.name}
                className="bg-wabi-paper p-4 rounded-2xl border border-wabi-accent/40 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Landmark size={13} className="text-wabi-stone shrink-0" />
                    <span className="text-xs font-medium text-wabi-ink truncate">{loan.name}</span>
                  </div>
                  <span className="text-xs font-bold text-wabi-up tabular-nums shrink-0">
                    已清償 {loan.paidPct.toFixed(1)}%
                  </span>
                </div>

                <div className="w-full h-2 bg-wabi-bg rounded-full overflow-hidden border border-wabi-accent/20">
                  <div
                    className="h-full bg-wabi-up rounded-full transition-all duration-700"
                    style={{ width: `${loan.paidPct}%` }}
                  />
                </div>

                <div className="flex items-center justify-between text-[10px] text-wabi-stone gap-2 flex-wrap">
                  <span>
                    剩餘 <strong className="text-wabi-ink tabular-nums">{formatCurrency(loan.remaining)}</strong> / 原額{' '}
                    {editingLoanName === loan.name ? (
                      <span className="inline-flex items-center gap-1">
                        <input
                          type="number"
                          value={editingLoanVal}
                          onChange={(e) => setEditingLoanVal(e.target.value)}
                          className="w-20 bg-wabi-bg px-1.5 py-0.5 rounded border border-wabi-ink/40 text-wabi-ink text-[10px]"
                          autoFocus
                        />
                        <button
                          type="button"
                          onClick={() => saveLoanOrigin(loan.name)}
                          className="text-wabi-ink font-bold underline"
                        >
                          存
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingLoanName(loan.name);
                          setEditingLoanVal(String(loan.originalAmount));
                        }}
                        className="underline decoration-dotted hover:text-wabi-ink tabular-nums"
                        title="點擊修改原始貸款總額"
                      >
                        {formatCurrency(loan.originalAmount)}
                      </button>
                    )}
                  </span>
                  {loan.estMonthsLeft !== null && (
                    <span className="tabular-nums">
                      預估約剩 <strong>{loan.estMonthsLeft}</strong> 期
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Interactive Bill Reminders */}
      <div className="space-y-3">
        <div className="flex justify-between items-center px-1">
          <div className="flex items-center gap-1.5">
            <CalendarClock size={13} className="text-wabi-stone" />
            <h3 className="text-xs font-serif text-wabi-ink">帳單與扣款提醒</h3>
          </div>
          <button
            type="button"
            onClick={() => setShowReminderManager(!showReminderManager)}
            className="text-[10px] text-wabi-ink font-semibold px-2.5 py-1 rounded-full bg-wabi-paper border border-wabi-accent/40 hover:bg-wabi-accent/20 transition-colors"
          >
            {showReminderManager ? '完成' : '管理 / 新增'}
          </button>
        </div>

        <AnimatePresence>
          {showReminderManager && (
            <motion.form
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              onSubmit={handleAddReminder}
              className="overflow-hidden"
            >
              <div className="bg-wabi-paper p-4 rounded-2xl border border-wabi-accent/40 space-y-2.5 mb-2">
                <div className="flex gap-2">
                  <input
                    placeholder="項目名稱（如：台新卡扣款）"
                    value={newRemName}
                    onChange={(e) => setNewRemName(e.target.value)}
                    className="flex-1 bg-wabi-bg px-3 py-2 rounded-xl text-xs text-wabi-ink border border-wabi-accent/25 outline-none"
                  />
                  <input
                    type="number"
                    min={1}
                    max={31}
                    placeholder="日(1-31)"
                    value={newRemDay}
                    onChange={(e) => setNewRemDay(e.target.value)}
                    className="w-20 bg-wabi-bg px-2.5 py-2 rounded-xl text-xs text-wabi-ink border border-wabi-accent/25 outline-none text-center"
                  />
                </div>
                <div className="flex gap-2">
                  <input
                    placeholder="備註（選填）"
                    value={newRemNote}
                    onChange={(e) => setNewRemNote(e.target.value)}
                    className="flex-1 bg-wabi-bg px-3 py-2 rounded-xl text-xs text-wabi-ink border border-wabi-accent/25 outline-none"
                  />
                  <button
                    type="submit"
                    disabled={savingRem || !newRemName.trim() || !newRemDay.trim()}
                    className="px-4 py-2 rounded-xl bg-wabi-ink text-wabi-bg text-[11px] font-medium disabled:opacity-30 flex items-center gap-1"
                  >
                    <Plus size={12} />
                    <span>新增</span>
                  </button>
                </div>
              </div>
            </motion.form>
          )}
        </AnimatePresence>

        <div className="space-y-2">
          {sortedReminders.length === 0 ? (
            <div className="bg-wabi-paper p-4 rounded-2xl border border-dashed border-wabi-accent/50 flex flex-col items-center gap-2.5 text-center">
              <p className="text-xs text-wabi-stone">尚未設定每月扣款與對帳日提醒</p>
              <button
                type="button"
                disabled={savingRem}
                onClick={handleImportPresetReminders}
                className="px-4 py-2 rounded-full bg-wabi-ink text-wabi-bg text-[10px] font-bold tracking-wider hover:opacity-90 disabled:opacity-40"
              >
                一鍵匯入您的 5 筆銀行扣款／同步日
              </button>
            </div>
          ) : (
            (showReminderManager ? sortedReminders : sortedReminders.slice(0, 5)).map((reminder) => {
              const badgeText =
                reminder.daysLeft === 0
                  ? '今天'
                  : reminder.daysLeft === 1
                    ? '明天'
                    : reminder.daysLeft !== null
                      ? `剩 ${reminder.daysLeft} 天`
                      : `每月 ${reminder.day} 日`;
              const isSoon = reminder.daysLeft !== null && reminder.daysLeft <= 3;

              return (
                <div
                  key={reminder.id}
                  className="bg-wabi-paper px-3.5 py-2.5 rounded-xl border border-wabi-accent/40 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-wabi-ink font-medium truncate">{reminder.name}</span>
                      <span className="text-[9px] text-wabi-stone shrink-0">每月 {reminder.day} 日</span>
                    </div>
                    {reminder.note && (
                      <p className="text-[10px] text-wabi-stone/80 truncate mt-0.5">{reminder.note}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`text-[10px] font-semibold px-2.5 py-0.5 rounded-full border tabular-nums ${
                        isSoon
                          ? 'bg-rose-50 text-rose-700 border-rose-200'
                          : 'bg-wabi-bg text-wabi-stone border-wabi-accent/30'
                      }`}
                    >
                      {badgeText}
                    </span>
                    {showReminderManager && (
                      <button
                        type="button"
                        onClick={() => handleDeleteReminder(reminder.id)}
                        className="p-1 text-rose-400 hover:text-rose-600"
                        title="刪除此提醒"
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
