import React, { useEffect, useMemo, useState } from 'react';
import { Asset, Liability, Investment } from '../types';
import {
  analyzePeriodFlow,
  analyzeFlowWithGemini,
  extractSnapshotDates,
  FlowAccountItem,
} from '../lib/flowAnalyzer';
import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { useAuth } from '../lib/AuthContext';
import { useToast } from '../lib/ToastContext';
import {
  ArrowRightLeft,
  Sparkles,
  Pencil,
  Check,
  X,
  TrendingUp,
  TrendingDown,
  Wallet,
  CreditCard,
  BarChart2,
  Info,
} from 'lucide-react';

interface FlowAnalysisSectionProps {
  assets: Asset[];
  liabilities: Liability[];
  investments: Investment[];
  hideBalances?: boolean;
}

export const FlowAnalysisSection: React.FC<FlowAnalysisSectionProps> = ({
  assets,
  liabilities,
  investments,
  hideBalances = false,
}) => {
  const { user } = useAuth();
  const { toast } = useToast();

  const dates = useMemo(
    () => extractSnapshotDates(assets, liabilities, investments),
    [assets, liabilities, investments]
  );

  const [toDate, setToDate] = useState<string>('');
  const [fromDate, setFromDate] = useState<string>('');
  const [kindFilter, setKindFilter] = useState<'all' | 'cash' | 'investment' | 'liability'>('all');
  const [userNotes, setUserNotes] = useState<Record<string, string>>({});
  const [editingNoteKey, setEditingNoteKey] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [aiReport, setAiReport] = useState<string>('');
  const [aiLoading, setAiLoading] = useState(false);

  // Default to comparing 2nd-latest -> latest snapshot
  useEffect(() => {
    if (dates.length >= 2) {
      if (!toDate || !dates.includes(toDate)) setToDate(dates[0]);
      if (!fromDate || !dates.includes(fromDate)) setFromDate(dates[1]);
    }
  }, [dates]);

  // Clear stale AI commentary when user switches period
  useEffect(() => {
    setAiReport('');
  }, [fromDate, toDate]);

  // Sync user's custom flow reason notes from Firestore
  useEffect(() => {
    if (!user) {
      setUserNotes({});
      return;
    }
    const ref = doc(db, `users/${user.uid}/settings`, 'flowNotes');
    const unsub = onSnapshot(
      ref,
      (snap) => {
        if (snap.exists()) {
          const raw = snap.data()?.notes;
          if (raw && typeof raw === 'object') {
            setUserNotes(raw as Record<string, string>);
          }
        }
      },
      (err) => {
        console.warn('flowNotes snapshot warning:', err?.message || err);
      }
    );
    return () => unsub();
  }, [user]);

  const effectiveFrom = fromDate && toDate && fromDate <= toDate ? fromDate : toDate;
  const effectiveTo = fromDate && toDate && fromDate <= toDate ? toDate : fromDate;

  const report = useMemo(() => {
    if (!effectiveFrom || !effectiveTo || effectiveFrom === effectiveTo) return null;
    return analyzePeriodFlow(assets, liabilities, investments, effectiveFrom, effectiveTo);
  }, [assets, liabilities, investments, effectiveFrom, effectiveTo]);

  const formatSigned = (n: number) => {
    if (hideBalances) return '•••••';
    const abs = Math.round(Math.abs(n)).toLocaleString('zh-TW');
    return `${n >= 0 ? '+' : '-'}NT$${abs}`;
  };

  const formatAbs = (n: number) => {
    if (hideBalances) return '•••••';
    return `NT$${Math.round(Math.abs(n)).toLocaleString('zh-TW')}`;
  };

  const saveNote = async (itemKey: string) => {
    if (!user || !report) return;
    const fullKey = `${report.fromDate}_${report.toDate}|${itemKey}`;
    const trimmed = noteDraft.trim();
    const nextNotes = { ...userNotes };
    if (trimmed) {
      nextNotes[fullKey] = trimmed;
    } else {
      delete nextNotes[fullKey];
    }
    setUserNotes(nextNotes);
    setEditingNoteKey(null);
    setNoteDraft('');
    try {
      await setDoc(
        doc(db, `users/${user.uid}/settings`, 'flowNotes'),
        { notes: nextNotes, updatedAt: new Date().toISOString() },
        { merge: true }
      );
      toast.success(trimmed ? '已儲存流動原因備註' : '已清除備註');
    } catch (err) {
      console.error(err);
      toast.error('備註儲存失敗', '請稍後再試');
    }
  };

  const handleRunAi = async () => {
    if (!report || aiLoading) return;
    setAiLoading(true);
    try {
      const text = await analyzeFlowWithGemini(report, userNotes);
      setAiReport(text);
    } catch (err: any) {
      if (err?.message === 'NO_API_KEY') {
        toast.warning('尚未設定 Gemini 金鑰', '請先到「設定」頁貼上免費 Gemini API Key 即可使用 AI 深度分析。');
      } else {
        toast.error('AI 分析失敗', err?.message || '請稍後再試');
      }
    } finally {
      setAiLoading(false);
    }
  };

  if (dates.length < 2) {
    return (
      <div className="bg-wabi-paper p-5 rounded-3xl border border-wabi-accent/10 shadow-sm space-y-2">
        <p className="text-[10px] text-wabi-stone uppercase tracking-widest">Cash Flow Attribution / 資金流動原因分析</p>
        <p className="text-xs text-wabi-stone leading-relaxed">
          至少需要 2 期歷史資產快照，系統才能自動拆解「實質儲蓄」、「投資加碼」、「貸款償還」與「市場漲跌」等流動原因。
        </p>
      </div>
    );
  }

  const filteredItems = report
    ? report.items.filter((it) => (kindFilter === 'all' ? true : it.kind === kindFilter))
    : [];

  const driverBars = report
    ? [
        { label: '銀行現金淨流動', value: report.cashFlowTwd, icon: Wallet },
        { label: '股票投資淨加碼', value: report.investCapitalFlowTwd, icon: BarChart2 },
        { label: '負債／卡費淨變動', value: report.debtPaydownTwd, icon: CreditCard },
        { label: '市場股價與匯率', value: report.marketAndFxTwd, icon: TrendingUp },
      ]
    : [];

  const maxBarAbs = Math.max(1, ...driverBars.map((b) => Math.abs(b.value)));

  const badgeStyle = (tone: FlowAccountItem['tone']) => {
    if (tone === 'positive') return 'bg-wabi-up/10 text-wabi-up border-wabi-up/25';
    if (tone === 'negative') return 'bg-wabi-down/10 text-wabi-down border-wabi-down/25';
    if (tone === 'transfer') return 'bg-amber-50 text-amber-800 border-amber-200';
    return 'bg-wabi-bg text-wabi-stone border-wabi-accent/30';
  };

  return (
    <div className="bg-wabi-paper p-5 rounded-3xl border border-wabi-accent/10 shadow-sm space-y-5">
      {/* Header & Period Picker */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5">
            <ArrowRightLeft size={13} className="text-wabi-stone" />
            <p className="text-[10px] text-wabi-stone uppercase tracking-widest">Cash Flow Attribution</p>
          </div>
          <h3 className="text-base font-serif text-wabi-ink">帳戶金額流動原因分析</h3>
        </div>

        <div className="flex items-center gap-1.5 text-[11px]">
          <select
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="bg-wabi-bg border border-wabi-accent/30 rounded-xl px-2.5 py-1.5 text-wabi-ink outline-none font-mono text-[11px]"
          >
            {dates.map((d) => (
              <option key={`from-${d}`} value={d}>
                {d}
              </option>
            ))}
          </select>
          <span className="text-wabi-stone">→</span>
          <select
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="bg-wabi-bg border border-wabi-accent/30 rounded-xl px-2.5 py-1.5 text-wabi-ink outline-none font-mono text-[11px]"
          >
            {dates.map((d) => (
              <option key={`to-${d}`} value={d}>
                {d}
              </option>
            ))}
          </select>
        </div>
      </div>

      {!report ? (
        <p className="text-xs text-wabi-stone py-4 text-center">請選擇兩個不同的日期進行流動原因比較。</p>
      ) : (
        <>
          {/* Plain-Chinese Headline Summary */}
          <div className="p-3.5 rounded-2xl bg-wabi-bg/70 border border-wabi-accent/20 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold text-wabi-stone uppercase tracking-wider">
                {report.fromDate} → {report.toDate} 淨資產變動
              </span>
              <span
                className={`text-sm font-serif font-bold tabular-nums ${
                  report.netWorthDelta >= 0 ? 'text-wabi-up' : 'text-wabi-down'
                }`}
              >
                {formatSigned(report.netWorthDelta)}
              </span>
            </div>
            <p className="text-xs text-wabi-ink leading-relaxed">{report.headline}</p>
            {report.transferInsight && (
              <div className="flex items-start gap-1.5 pt-1.5 border-t border-wabi-accent/20 text-[11px] text-amber-800">
                <Info size={13} className="shrink-0 mt-0.5" />
                <span>{report.transferInsight}</span>
              </div>
            )}
          </div>

          {/* 2x2 Key Attribution Cards */}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="p-3 rounded-2xl bg-wabi-bg/45 border border-wabi-accent/15 space-y-1">
              <p className="text-[10px] text-wabi-stone">個人實質儲蓄（不含漲跌）</p>
              <p
                className={`text-sm font-serif font-bold tabular-nums ${
                  report.realSavingsTwd >= 0 ? 'text-wabi-up' : 'text-wabi-down'
                }`}
              >
                {formatSigned(report.realSavingsTwd)}
              </p>
              <p className="text-[9px] text-wabi-stone/80">存款＋買股投入＋還債總和</p>
            </div>

            <div className="p-3 rounded-2xl bg-wabi-bg/45 border border-wabi-accent/15 space-y-1">
              <p className="text-[10px] text-wabi-stone">市場股價與匯率波動</p>
              <p
                className={`text-sm font-serif font-bold tabular-nums ${
                  report.marketAndFxTwd >= 0 ? 'text-wabi-up' : 'text-wabi-down'
                }`}
              >
                {formatSigned(report.marketAndFxTwd)}
              </p>
              <p className="text-[9px] text-wabi-stone/80">純市價與外幣匯率影響</p>
            </div>

            <div className="p-3 rounded-2xl bg-wabi-bg/45 border border-wabi-accent/15 space-y-1">
              <p className="text-[10px] text-wabi-stone">銀行現金淨流動</p>
              <p
                className={`text-sm font-serif font-bold tabular-nums ${
                  report.cashFlowTwd >= 0 ? 'text-wabi-up' : 'text-wabi-down'
                }`}
              >
                {formatSigned(report.cashFlowTwd)}
              </p>
              <p className="text-[9px] text-wabi-stone/80">台幣與外幣存款原幣增減</p>
            </div>

            <div className="p-3 rounded-2xl bg-wabi-bg/45 border border-wabi-accent/15 space-y-1">
              <p className="text-[10px] text-wabi-stone">投資加碼 ／ 負債變動</p>
              <p className="text-xs font-serif font-bold tabular-nums text-wabi-ink">
                買股 {formatSigned(report.investCapitalFlowTwd)}
              </p>
              <p className="text-[10px] font-mono tabular-nums text-wabi-stone">
                減債 {formatSigned(report.debtPaydownTwd)}
              </p>
            </div>
          </div>

          {/* 4-Driver Horizontal Contribution Bars */}
          <div className="space-y-2.5 pt-1">
            <p className="text-[10px] text-wabi-stone uppercase tracking-widest">四維資金動因拆解</p>
            {driverBars.map((bar) => {
              const widthPct = Math.max(4, Math.round((Math.abs(bar.value) / maxBarAbs) * 100));
              const Icon = bar.icon;
              return (
                <div key={bar.label} className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="flex items-center gap-1.5 text-wabi-ink">
                      <Icon size={12} className="text-wabi-stone" />
                      {bar.label}
                    </span>
                    <span
                      className={`font-mono font-semibold tabular-nums ${
                        bar.value > 0
                          ? 'text-wabi-up'
                          : bar.value < 0
                            ? 'text-wabi-down'
                            : 'text-wabi-stone'
                      }`}
                    >
                      {formatSigned(bar.value)}
                    </span>
                  </div>
                  <div className="h-2 w-full bg-wabi-bg rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${
                        bar.value >= 0 ? 'bg-wabi-up/70' : 'bg-wabi-down/70'
                      }`}
                      style={{ width: `${Math.abs(bar.value) < 1 ? 0 : widthPct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {/* One-Click Gemini AI Deep Commentary */}
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={handleRunAi}
              disabled={aiLoading}
              className="w-full py-2.5 px-4 rounded-2xl bg-wabi-ink text-wabi-bg text-xs font-medium flex items-center justify-center gap-2 hover:opacity-90 transition-opacity disabled:opacity-50"
            >
              <Sparkles size={13} className={aiLoading ? 'animate-spin' : ''} />
              <span>{aiLoading ? 'AI 正在分析本期資金流向...' : '✨ AI 深度解讀本期流動原因'}</span>
            </button>

            {aiReport && (
              <div className="p-3.5 rounded-2xl bg-wabi-bg/80 border border-wabi-accent/30 space-y-1.5">
                <p className="text-[10px] font-semibold text-wabi-stone uppercase tracking-widest">
                  AI 財務顧問解讀
                </p>
                <div className="text-xs text-wabi-ink leading-relaxed whitespace-pre-line">
                  {aiReport}
                </div>
              </div>
            )}
          </div>

          {/* Per-Account Movement List with Auto-Inferred Reason & Editable Cloud Note */}
          <div className="space-y-3 pt-2 border-t border-wabi-accent/15">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <p className="text-[10px] text-wabi-stone uppercase tracking-widest">
                各帳戶流動明細（{filteredItems.length} 筆變動）
              </p>
              <div className="flex gap-1 bg-wabi-bg p-0.5 rounded-full border border-wabi-accent/20">
                {(
                  [
                    { id: 'all', label: '全部' },
                    { id: 'cash', label: '存款' },
                    { id: 'investment', label: '持股' },
                    { id: 'liability', label: '負債' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setKindFilter(tab.id)}
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-medium transition-colors ${
                      kindFilter === tab.id
                        ? 'bg-wabi-ink text-wabi-bg'
                        : 'text-wabi-stone hover:text-wabi-ink'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredItems.length === 0 ? (
              <p className="text-xs text-wabi-stone text-center py-4">此分類在本期間內無金額變動。</p>
            ) : (
              <div className="space-y-2">
                {filteredItems.map((it) => {
                  const fullNoteKey = `${report.fromDate}_${report.toDate}|${it.key}`;
                  const savedNote = userNotes[fullNoteKey];
                  const isEditingThis = editingNoteKey === it.key;

                  return (
                    <div
                      key={it.key}
                      className="p-3 rounded-2xl bg-wabi-bg/45 border border-wabi-accent/15 space-y-1.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-semibold text-wabi-ink">{it.name}</span>
                            {it.bank && it.bank !== it.name && (
                              <span className="text-[10px] text-wabi-stone">{it.bank}</span>
                            )}
                            <span
                              className={`px-2 py-0.5 rounded-full text-[9px] font-semibold border ${badgeStyle(
                                it.tone
                              )}`}
                            >
                              {it.reasonTag}
                            </span>
                          </div>
                          <p className="text-[10px] text-wabi-stone leading-relaxed">
                            {it.reasonDetail}
                          </p>
                        </div>

                        <div className="text-right shrink-0 space-y-0.5">
                          <p
                            className={`text-xs font-serif font-bold tabular-nums flex items-center justify-end gap-0.5 ${
                              it.netImpact >= 0 ? 'text-wabi-up' : 'text-wabi-down'
                            }`}
                          >
                            {it.netImpact >= 0 ? <TrendingUp size={11} /> : <TrendingDown size={11} />}
                            {formatSigned(it.netImpact)}
                          </p>
                          <p className="text-[9px] text-wabi-stone font-mono tabular-nums">
                            {formatAbs(it.prevTwd)} → {formatAbs(it.currTwd)}
                          </p>
                        </div>
                      </div>

                      {/* Custom user reason note (saved to Firestore) */}
                      {isEditingThis ? (
                        <div className="flex items-center gap-1.5 pt-1">
                          <input
                            autoFocus
                            type="text"
                            placeholder="寫下原因（如：發薪、日本旅遊、繳所得稅）"
                            value={noteDraft}
                            onChange={(e) => setNoteDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') saveNote(it.key);
                              if (e.key === 'Escape') setEditingNoteKey(null);
                            }}
                            className="flex-1 bg-wabi-paper px-2.5 py-1.5 rounded-xl text-[11px] text-wabi-ink border border-wabi-accent/40 outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => saveNote(it.key)}
                            className="p-1.5 rounded-lg bg-wabi-ink text-wabi-bg"
                            title="儲存備註"
                          >
                            <Check size={12} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingNoteKey(null)}
                            className="p-1.5 rounded-lg bg-wabi-bg text-wabi-stone border border-wabi-accent/30"
                            title="取消"
                          >
                            <X size={12} />
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-2 pt-0.5">
                          {savedNote ? (
                            <p className="text-[11px] text-wabi-ink bg-wabi-paper px-2.5 py-1 rounded-lg border border-wabi-accent/20">
                              📝 {savedNote}
                            </p>
                          ) : (
                            <span />
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setEditingNoteKey(it.key);
                              setNoteDraft(savedNote || '');
                            }}
                            className="text-[10px] text-wabi-stone hover:text-wabi-ink flex items-center gap-1 shrink-0"
                          >
                            <Pencil size={10} />
                            <span>{savedNote ? '編輯原因' : '記原因'}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
