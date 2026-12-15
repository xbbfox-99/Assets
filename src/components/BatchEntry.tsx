import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence, Reorder, useDragControls } from 'motion/react';
import { X, Save, Calculator, Landmark, Plus, ChevronUp, ChevronDown, RefreshCw, TrendingUp, TrendingDown, Trash2, GripVertical, Copy, Camera, List, Layers, KeyRound } from 'lucide-react';
import { db, auth, OperationType, handleFirestoreError } from '../lib/firebase';
import { useAuth } from '../lib/AuthContext';
import { collection, addDoc, doc, setDoc, getDoc, deleteDoc } from 'firebase/firestore';
import { INSTITUTIONS, ProjectItem, DEFAULT_ASSETS, DEFAULT_LIABILITIES, DEFAULT_INVESTMENTS } from '../constants';
import { Asset, Liability, Investment, AutoSyncDraft, AutoSyncDraftItem } from '../types';
import { getExchangeRate } from '../lib/exchangeRate';
import { getEffectiveSymbol } from '../lib/stockHelper';
import { getSavedGeminiApiKey, saveGeminiApiKeyEverywhere, parseScreenshotsWithGemini } from '../lib/screenshotParser';
import { useToast } from '../lib/ToastContext';
import { getLocalDateKey, parseDateInputToTimestamp } from '../lib/dateUtils';

interface BatchEntryProps {
  onClose: () => void;
  initialItems?: (Asset | Liability | Investment)[];
  isClone?: boolean;
  autoSyncDraft?: AutoSyncDraft | null;
  latestSnapshotItems?: (Asset | Liability | Investment)[];
}

// Internal component for Draggable items with restricted handle
const BankItem: React.FC<{
  item: ProjectItem;
  instIdx: number;
  itemIdx: number;
  totalItems: number;
  amounts: { [key: string]: string };
  currencies: { [key: string]: string };
  exchangeRates: { [key: string]: string };
  investmentData: { [key: string]: { shares: string, price: string, cost?: string } };
  marketPrices: Record<string, number>;
  confirmingDelete: { instIdx: number, itemId: string } | null;
  fetchingRates: Record<string, boolean>;
  draftMeta?: AutoSyncDraftItem;
  screenshotNote?: string;
  handleAmountChange: (id: string, value: string) => void;
  handleCurrencyChange: (id: string, value: string) => void;
  handleExchangeRateChange: (id: string, value: string) => void;
  handleInvestmentChange: (id: string, field: 'shares' | 'price' | 'cost', value: string) => void;
  handleDeleteItem: (instIdx: number, itemId: string) => void;
  onMove: (idx: number, direction: 'up' | 'down') => void;
  calculatePL: (item: ProjectItem) => { profit: number, percent: number } | null;
}> = ({ 
  item, 
  instIdx, 
  itemIdx,
  totalItems,
  amounts, 
  currencies,
  exchangeRates,
  investmentData, 
  marketPrices, 
  confirmingDelete, 
  handleAmountChange, 
  handleCurrencyChange,
  handleInvestmentChange, 
  handleDeleteItem,
  onMove,
  calculatePL,
  handleExchangeRateChange,
  fetchingRates,
  draftMeta,
  screenshotNote
}) => {
  const pl = item.type === 'investment' ? calculatePL(item) : null;
  const currentCurrency = currencies[item.id] || item.currency || 'TWD';
  const currentExRate = exchangeRates[item.id] || (item as any).exchangeRate?.toString() || '1';
  const isFetchingRate = fetchingRates[item.id];

  return (
    <motion.div 
      layout
      className="group/item space-y-3 p-3.5 sm:p-4 rounded-2xl bg-wabi-bg/20 hover:bg-wabi-bg/40 border border-wabi-accent/10 hover:border-wabi-accent/30 transition-all relative"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {/* SORT BUTTONS - NEW REPLACEMENT FOR DRAG HANDLE */}
          <div className="flex flex-col gap-0.5 sm:opacity-40 group-hover/item:opacity-100 transition-opacity">
            <button 
              disabled={itemIdx === 0}
              onClick={() => onMove(itemIdx, 'up')}
              className="p-1 text-wabi-stone hover:text-wabi-ink disabled:opacity-10 transition-colors"
            >
              <ChevronUp size={14} />
            </button>
            <button 
              disabled={itemIdx === totalItems - 1}
              onClick={() => onMove(itemIdx, 'down')}
              className="p-1 text-wabi-stone hover:text-wabi-ink disabled:opacity-10 transition-colors"
            >
              <ChevronDown size={14} />
            </button>
          </div>
          
          <button 
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              handleDeleteItem(instIdx, item.id);
            }}
            className={`flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center transition-all z-20 gap-2 ${
              confirmingDelete?.itemId === item.id 
                ? 'bg-rose-500/80 text-white w-auto px-4 ring-1 ring-rose-300' 
                : 'text-rose-400/40 hover:text-wabi-up hover:bg-rose-50'
            }`}
          >
            <Trash2 size={confirmingDelete?.itemId === item.id ? 14 : 16} />
            {confirmingDelete?.itemId === item.id && (
              <span className="text-[10px] font-bold">確定移除？</span>
            )}
          </button>
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <p className="text-sm font-semibold text-wabi-ink truncate max-w-[160px] sm:max-w-[200px]">{item.name}</p>
              {screenshotNote && (
                <span
                  title={screenshotNote}
                  className="px-1.5 py-0.5 text-[8px] font-semibold rounded-full border bg-indigo-50 text-indigo-700 border-indigo-200"
                >
                  📷 截圖辨識
                </span>
              )}
              {draftMeta && !screenshotNote && (
                <span
                  title={draftMeta.source}
                  className={`px-1.5 py-0.5 text-[8px] font-semibold rounded-full border ${
                    draftMeta.status === 'synced'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-amber-50 text-amber-700 border-amber-200'
                  }`}
                >
                  {draftMeta.status === 'synced' ? '已自動同步' : '沿用上期・待確認'}
                </span>
              )}
            </div>
            {(screenshotNote || draftMeta?.source) && (
              <p className="text-[9px] text-wabi-stone/80 truncate max-w-[210px]">{screenshotNote || draftMeta?.source}</p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-1.5 py-0.5 text-[8px] font-mono font-medium tracking-wide bg-wabi-accent/60 text-wabi-stone rounded border border-wabi-accent/20 uppercase">
                {(item.type === 'investment' ? (item.symbol || getEffectiveSymbol(item) || '股票') : item.symbol) || (
                  item.category === 'saving' ? '資產' : 
                  item.category === 'foreign' ? '外幣資產' : 
                  item.category === 'card' ? '卡費' : 
                  item.category === 'loan' ? '負債' : 
                  (item.type === 'asset' ? '資產' : '負債')
                )}
              </span>
              {(item.category === 'foreign' || item.type === 'investment') && (
                <div className="flex bg-wabi-bg rounded-md p-0.5 border border-wabi-accent/10">
                  {['TWD', 'USD', 'JPY', 'EUR'].map((curr) => (
                    <button
                      key={curr}
                      onClick={() => handleCurrencyChange(item.id, curr)}
                      className={`px-1.5 py-0.5 text-[8px] font-bold rounded ${currentCurrency === curr ? 'bg-wabi-ink text-white shadow-sm' : 'text-wabi-stone hover:text-wabi-ink'}`}
                    >
                      {curr}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-col items-stretch sm:items-end gap-2 w-full sm:w-auto">
          <div className="flex items-center gap-1 w-full sm:w-auto">
            {item.type !== 'investment' ? (
              <div className="relative flex items-center bg-wabi-bg/35 px-3 py-1.5 rounded-xl border border-wabi-accent/15 focus-within:border-wabi-ink/60 transition-all shadow-sm w-full sm:w-auto">
                <input
                  type="number"
                  placeholder="0"
                  value={amounts[item.id] || ''}
                  onChange={e => handleAmountChange(item.id, e.target.value)}
                  className="w-full sm:w-32 bg-transparent text-right font-serif text-base text-wabi-ink outline-none transition-colors tabular-nums"
                />
                <span className="text-[10px] text-wabi-stone font-semibold ml-2 pl-2 border-l border-wabi-accent/20 w-8 text-left">{currentCurrency}</span>
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-2 w-full sm:w-auto">
                <div className="min-w-0">
                  <p className="text-[8px] text-wabi-stone uppercase tracking-wider text-right pr-1 mb-0.5">股數 Shares</p>
                  <div className="bg-wabi-bg/35 px-2 py-1.5 rounded-xl border border-wabi-accent/15 focus-within:border-wabi-ink/60 transition-all">
                    <input
                      type="number"
                      placeholder="0"
                      value={investmentData[item.id]?.shares || ''}
                      onChange={e => handleInvestmentChange(item.id, 'shares', e.target.value)}
                      className="w-full bg-transparent text-right font-serif text-xs text-wabi-ink outline-none tabular-nums"
                    />
                  </div>
                </div>
                <div className="min-w-0">
                  <p className="text-[8px] text-wabi-stone uppercase tracking-wider text-right pr-1 mb-0.5">成本 Cost</p>
                  <div className="bg-wabi-bg/35 px-2 py-1.5 rounded-xl border border-wabi-accent/15 focus-within:border-wabi-ink/60 transition-all">
                    <input
                      type="number"
                      placeholder="0"
                      value={investmentData[item.id]?.cost || ''}
                      onChange={e => handleInvestmentChange(item.id, 'cost', e.target.value)}
                      className="w-full bg-transparent text-right font-serif text-xs text-wabi-ink outline-none tabular-nums"
                    />
                  </div>
                </div>
                <div className="min-w-0">
                  <p className="text-[8px] text-wabi-stone uppercase tracking-wider text-right pr-1 mb-0.5 truncate">市價 Price</p>
                  <div className="bg-wabi-bg/35 px-2 py-1.5 rounded-xl border border-wabi-accent/15 focus-within:border-wabi-ink/60 transition-all">
                    <input
                      type="number"
                      placeholder="0"
                      value={investmentData[item.id]?.price || ''}
                      onChange={e => handleInvestmentChange(item.id, 'price', e.target.value)}
                      className={`w-full bg-transparent text-right font-serif text-xs outline-none transition-colors tabular-nums ${
                        (() => {
                          const eff = getEffectiveSymbol(item);
                          const isLive = Boolean(
                            (item.symbol && marketPrices[item.symbol.toUpperCase()]) ||
                            (eff && marketPrices[eff.toUpperCase()]) ||
                            (item.name && marketPrices[item.name.trim()])
                          );
                          return isLive ? 'text-wabi-up font-bold' : 'text-wabi-ink';
                        })()
                      }`}
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
          
          {currentCurrency !== 'TWD' && (
            <div className="flex flex-col sm:items-end gap-1 w-full sm:w-auto">
              <div className="flex items-center justify-between sm:justify-end gap-2">
                <span className="text-[8px] text-wabi-stone uppercase tracking-widest flex items-center gap-1">
                  匯率 Rate
                  {isFetchingRate && <RefreshCw size={8} className="animate-spin" />}
                </span>
                <div className="bg-wabi-bg/35 px-2.5 py-1 rounded-xl border border-wabi-accent/15 focus-within:border-wabi-ink/60 transition-all">
                  <input
                    type="number"
                    step="0.0001"
                    placeholder="1.0"
                    value={currentExRate}
                    onChange={e => handleExchangeRateChange(item.id, e.target.value)}
                    className={`w-16 bg-transparent text-right font-serif text-[10px] text-wabi-ink outline-none transition-opacity ${isFetchingRate ? 'opacity-50' : 'opacity-100'}`}
                  />
                </div>
              </div>
              <p className="text-[10px] text-wabi-stone font-semibold tabular-nums text-right">
                ≈ {new Intl.NumberFormat('zh-TW', { style: 'currency', currency: 'TWD', maximumFractionDigits: 0 }).format(
                  (item.type === 'investment' 
                    ? (Number(investmentData[item.id]?.shares || 0) * Number(investmentData[item.id]?.price || 0))
                    : Number(amounts[item.id] || 0)) * Number(currentExRate)
                )}
              </p>
            </div>
          )}
        </div>
      </div>
      
      {pl && (
        <div className="flex items-center justify-end gap-2 text-[10px] border-t border-wabi-accent/5 pt-1.5">
          <span className="text-wabi-stone text-[8px] uppercase tracking-wider font-medium">本期損益 Profit/Loss:</span>
          <div className={`flex items-center gap-1 font-bold ${pl.profit >= 0 ? 'text-wabi-up' : 'text-wabi-down'}`}>
            {pl.profit >= 0 ? <TrendingUp size={10} /> : <TrendingDown size={10} />}
            <span>${Math.abs(pl.profit).toLocaleString()}</span>
            <span className="opacity-75">({pl.percent.toFixed(2)}%)</span>
          </div>
        </div>
      )}
    </motion.div>
  );
};

export const BatchEntry: React.FC<BatchEntryProps> = ({ onClose, initialItems, isClone, autoSyncDraft, latestSnapshotItems }) => {
  const { user } = useAuth();
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [date, setDate] = useState(autoSyncDraft?.targetDate || getLocalDateKey(new Date()));
  const [institutions, setInstitutions] = useState<any[]>([]);
  const [hasLoadedTemplates, setHasLoadedTemplates] = useState(false);
  const [draftMetaByItemId, setDraftMetaByItemId] = useState<Record<string, AutoSyncDraftItem>>({});
  
  const isEditing = !!initialItems;
  
  // Track amounts and investment details
  const [amounts, setAmounts] = useState<{ [key: string]: string }>({});
  const [currencies, setCurrencies] = useState<{ [key: string]: string }>({});
  const [exchangeRates, setExchangeRates] = useState<{ [key: string]: string }>({});
  const [investmentData, setInvestmentData] = useState<{ [key: string]: { shares: string, price: string, cost?: string } }>({});
  const [marketPrices, setMarketPrices] = useState<Record<string, number>>({});
  const [fetchingRates, setFetchingRates] = useState<Record<string, boolean>>({});
  const [isFetching, setIsFetching] = useState(false);
  const [isParsingScreenshot, setIsParsingScreenshot] = useState(false);
  const [screenshotNotes, setScreenshotNotes] = useState<Record<string, string>>({});
  const [showApiKeyModal, setShowApiKeyModal] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [viewMode, setViewMode] = useState<'paged' | 'quick'>('quick');
  const [onlyPendingFilter, setOnlyPendingFilter] = useState(false);
  const [currentInstIndex, setCurrentInstIndex] = useState(0);
  const [swipeDirection, setSwipeDirection] = useState(0);
  const tabsRef = React.useRef<HTMLDivElement>(null);
  const screenshotInputRef = React.useRef<HTMLInputElement>(null);

  // Auto-scroll active tab into view
  useEffect(() => {
    if (tabsRef.current) {
      const activeTab = tabsRef.current.children[currentInstIndex] as HTMLElement;
      if (activeTab) {
        activeTab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
      }
    }
  }, [currentInstIndex]);

  // UI state for adding items
  const [addingToInstId, setAddingToInstId] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<{instIdx: number, itemId: string} | null>(null);
  const [isAddingBank, setIsAddingBank] = useState(false);
  const [confirmingBankDelete, setConfirmingBankDelete] = useState<number | null>(null);
  const [newBankName, setNewBankName] = useState('');
  const [newItemName, setNewItemName] = useState('');
  const [newItemSymbol, setNewItemSymbol] = useState('');
  const [newItemType, setNewItemType] = useState<'asset' | 'foreign_asset' | 'card' | 'liability' | 'investment'>('asset');

  // Load persistence templates and merge with initialItems if editing
  useEffect(() => {
    const normalizeBankName = (name: string) => {
      if (name === '台新' || name === '台新銀行') return '台新銀行';
      return name;
    };

    const fetchTemplatesAndInitial = async () => {
      if (!user) return;
      
      let baseInstitutions = [...INSTITUTIONS];
      try {
        const docSnap = await getDoc(doc(db, `users/${user.uid}/settings`, 'templates'));
        if (docSnap.exists() && docSnap.data().institutions) {
          const storedInsts = docSnap.data().institutions;
          // Merge missing defaults from constants (e.g. newly added "中鋼持股信託" or new items)
          const updatedStoredInsts = storedInsts.map((sInst: any) => {
            // Remove requested items: 兆豐存款, 台新證卷 and 中鋼持股信託's 投資項目/負債
            if (sInst.name === '兆豐銀行') {
              sInst.items = (sInst.items || []).filter((i: any) => i.name !== '兆豐存款');
            }
            if (sInst.name === '台新銀行') {
              sInst.items = (sInst.items || []).filter((i: any) => i.name !== '台新證卷');
            }
            if (sInst.name === '中鋼持股信託') {
              sInst.items = (sInst.items || []).filter((i: any) => i.name !== '投資項目' && i.type !== 'liability');
            }

            const defaultInst = INSTITUTIONS.find(d => d.id === sInst.id);
            // Deduplicate existing items by ID first
            const existingIds = new Set();
            const uniqueExistingItems = (sInst.items || []).filter((i: any) => {
              if (!i.id || existingIds.has(i.id)) return false;
              existingIds.add(i.id);
              return true;
            }).map((i: any) => {
              // Normalize legacy 00551L typo to 009816
              if (i.name === '凱基台灣TOP50' && (i.symbol === '00551L' || !i.symbol)) {
                return { ...i, symbol: '009816' };
              }
              if (i.type === 'investment' && !i.symbol) {
                const eff = getEffectiveSymbol(i);
                if (eff) return { ...i, symbol: eff };
              }
              return i;
            });
            sInst.items = uniqueExistingItems;

            // DO NOT automatically restore missing default items for existing institutions.
            // If the user deleted an item from a bank, it should stay deleted.
            return { ...sInst, items: uniqueExistingItems };
          });

          const storedIds = new Set(updatedStoredInsts.map((inst: any) => inst.id));
          const newFromDefaults = INSTITUTIONS.filter(inst => !storedIds.has(inst.id));
          
          if (newFromDefaults.length > 0) {
            // Find "股票與投資" or similar to place it after
            const investIdx = updatedStoredInsts.findIndex((inst: any) => inst.name.includes('投資') || inst.name.includes('股票'));
            if (investIdx !== -1) {
              baseInstitutions = [
                ...updatedStoredInsts.slice(0, investIdx + 1),
                ...newFromDefaults,
                ...updatedStoredInsts.slice(investIdx + 1)
              ];
            } else {
              baseInstitutions = [...updatedStoredInsts, ...newFromDefaults];
            }
          } else {
            baseInstitutions = updatedStoredInsts;
          }

          // Final safety deduplication of institutions by ID and items within them
          const finalInstIds = new Set();
          baseInstitutions = baseInstitutions.filter(inst => {
            if (finalInstIds.has(inst.id)) return false;
            finalInstIds.add(inst.id);

            // Deduplicate items within this institution
            const seenItemIds = new Set();
            const seenItemNames = new Set();
            inst.items = inst.items.filter((item: any) => {
              const nameKey = item.name.trim();
              if (seenItemIds.has(item.id) || seenItemNames.has(nameKey)) return false;
              seenItemIds.add(item.id);
              seenItemNames.add(nameKey);
              return true;
            });

            return true;
          });
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, `users/${user.uid}/settings/templates`);
      }

      if (initialItems && initialItems.length > 0) {
        const newAmounts: Record<string, string> = { ...amounts };
        const newCurrencies: Record<string, string> = { ...currencies };
        const newExRates: Record<string, string> = { ...exchangeRates };
        const newInvest: Record<string, any> = { ...investmentData };
        
        const firstItem = initialItems[0];
        const parsedDateKey = getLocalDateKey(firstItem.updatedAt);
        if (parsedDateKey) setDate(parsedDateKey);

        // Group initial items by bank
        const groupedBatchItems: Record<string, (Asset | Liability | Investment)[]> = {};
        initialItems.forEach(item => {
          const bankName = normalizeBankName((item as any).bank || '其他');
          if (!groupedBatchItems[bankName]) groupedBatchItems[bankName] = [];
          groupedBatchItems[bankName].push(item);
          
          if (item.type === 'investment') {
            newInvest[item.id] = {
              shares: (item as any).shares?.toString() || '',
              price: (item as any).marketPrice?.toString() || '',
              cost: (item as any).avgCost?.toString() || ''
            };
            newCurrencies[item.id] = (item as any).currency || 'TWD';
            newExRates[item.id] = (item as any).exchangeRate?.toString() || '1';
          } else {
            newAmounts[item.id] = item.amount?.toString() || '';
            newCurrencies[item.id] = (item as any).currency || 'TWD';
            newExRates[item.id] = (item as any).exchangeRate?.toString() || '1';
          }
        });

        // Merge initial items into base institutions
        const mergedInstitutions = baseInstitutions.map(inst => ({
          ...inst,
          items: [...inst.items]
        }));
        
        Object.entries(groupedBatchItems).forEach(([bankName, batchItems]) => {
          let existingInst = mergedInstitutions.find(inst => normalizeBankName(inst.name) === bankName);
          
          const batchProjectItems: ProjectItem[] = batchItems.map(item => ({
            id: item.id,
            name: item.name,
            bank: bankName,
            category: (item as any).category,
            type: item.type as any,
            symbol: (item as any).symbol,
            currency: (item as any).currency || 'TWD'
          }));

          if (existingInst) {
            // Deduplicate batch items by ID (first) then by name to ensure clean merge
            const seenIds = new Set();
            const uniqueBatchItems = batchProjectItems.filter(bi => {
              if (seenIds.has(bi.id)) return false;
              seenIds.add(bi.id);
              return true;
            });

            // Replace matching template items with batch items (matching by name)
            existingInst.items = existingInst.items.map(templateItem => {
              const matchedBatchItem = uniqueBatchItems.find(bi => bi.name.trim() === templateItem.name.trim());
              return matchedBatchItem || templateItem;
            });

            // Add batch items that weren't in the template (by name or ID)
            const templateItemNames = new Set(existingInst.items.map(ti => ti.name.trim()));
            const templateItemIds = new Set(existingInst.items.map(ti => ti.id));
            
            uniqueBatchItems.forEach(bi => {
              if (!templateItemNames.has(bi.name.trim()) && !templateItemIds.has(bi.id)) {
                existingInst!.items.push(bi);
              }
            });
          } else {
            // New bank from historical data
            mergedInstitutions.push({
              id: `inst-${bankName}`,
              name: bankName,
              items: batchProjectItems
            });
          }
        });

        // Initialize empty states for template items that weren't in this specific batch
        mergedInstitutions.forEach(inst => {
          inst.items.forEach(item => {
            if (newCurrencies[item.id] === undefined) {
              newCurrencies[item.id] = item.currency || (item.category === 'foreign' ? 'USD' : 'TWD');
            }
            if (newExRates[item.id] === undefined) {
              newExRates[item.id] = (item as any).exchangeRate?.toString() || '1';
            }
            if (newAmounts[item.id] === undefined) newAmounts[item.id] = '';
            if (item.type === 'investment' && newInvest[item.id] === undefined) {
              newInvest[item.id] = { shares: '', price: '', cost: '' };
            }
          });
        });

        setInstitutions(mergedInstitutions);
        setAmounts(newAmounts);
        setCurrencies(newCurrencies);
        setExchangeRates(newExRates);
        setInvestmentData(newInvest);
      } else if (autoSyncDraft && autoSyncDraft.items) {
        const newAmounts: Record<string, string> = {};
        const newCurrencies: Record<string, string> = {};
        const newExRates: Record<string, string> = {};
        const newInvest: Record<string, { shares: string; price: string; cost?: string }> = {};
        const newDraftMeta: Record<string, AutoSyncDraftItem> = {};

        if (autoSyncDraft.targetDate) {
          setDate(autoSyncDraft.targetDate);
        }

        const draftInstitutions = baseInstitutions.map((inst) => ({
          ...inst,
          items: [...inst.items],
        }));

        const draftEntries = Object.values(autoSyncDraft.items) as AutoSyncDraftItem[];
        const draftByName = new Map<string, AutoSyncDraftItem>();
        draftEntries.forEach((entry) => {
          if (entry?.name) {
            draftByName.set(entry.name.trim(), entry);
            draftByName.set(entry.name.trim().toUpperCase(), entry);
          }
        });

        const matchedDraftEntries = new Set<AutoSyncDraftItem>();

        draftInstitutions.forEach((inst) => {
          inst.items.forEach((item: ProjectItem) => {
            const effSymbol = item.type === 'investment' ? getEffectiveSymbol(item).toUpperCase() : '';
            const matched =
              draftByName.get(item.name.trim()) ||
              (item.symbol ? draftByName.get(item.symbol.trim().toUpperCase()) : undefined) ||
              (effSymbol ? draftByName.get(effSymbol) : undefined);
            const curr = matched?.currency || item.currency || (item.category === 'foreign' ? 'USD' : 'TWD');
            newCurrencies[item.id] = curr;
            newExRates[item.id] = matched?.exchangeRate != null
              ? String(matched.exchangeRate)
              : ((item as any).exchangeRate?.toString() || '1');

            if (matched) {
              matchedDraftEntries.add(matched);
              newDraftMeta[item.id] = matched;
              if (item.type === 'investment') {
                newInvest[item.id] = {
                  shares: matched.shares != null ? String(matched.shares) : '',
                  price: matched.marketPrice != null ? String(matched.marketPrice) : '',
                  cost: matched.avgCost != null ? String(matched.avgCost) : '',
                };
              } else {
                newAmounts[item.id] = matched.amount != null ? String(matched.amount) : '';
              }
            } else {
              newAmounts[item.id] = '';
              if (item.type === 'investment') {
                newInvest[item.id] = { shares: '', price: '', cost: '' };
              }
            }
          });
        });

        // Preserve custom holdings or synced items that are not in the saved template yet
        draftEntries.forEach((entry, idx) => {
          if (!entry?.name || matchedDraftEntries.has(entry)) return;
          const entryName = entry.name.trim();
          const entryType = entry.type || 'asset';
          const rawBank = normalizeBankName(entry.bank || (entryType === 'investment' ? '股票與投資' : '其他'));

          let targetInst =
            entryType === 'investment'
              ? draftInstitutions.find((inst) => normalizeBankName(inst.name) === rawBank) ||
                draftInstitutions.find((inst) => inst.id === 'inst-invest' || inst.name === '股票與投資')
              : draftInstitutions.find((inst) => normalizeBankName(inst.name) === rawBank);

          if (!targetInst) {
            targetInst = {
              id: entryType === 'investment' ? 'inst-invest' : `inst-draft-${idx}`,
              name: rawBank,
              items: [],
            };
            draftInstitutions.push(targetInst);
          }

          const sym = entryType === 'investment' ? ((entry as any).symbol || getEffectiveSymbol({ name: entryName })) : undefined;
          const curr = (entry.currency || 'TWD') as ProjectItem['currency'];
          const newId = `draft-${idx}-${entryName.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'item'}`;
          const newItem: ProjectItem = {
            id: newId,
            name: entryName,
            bank: targetInst.name,
            category:
              (entry as any).category ||
              (entryType === 'investment' ? 'stock' : entryType === 'liability' ? 'loan' : curr !== 'TWD' ? 'foreign' : 'saving'),
            type: entryType,
            symbol: sym || undefined,
            currency: curr,
          };

          targetInst.items.push(newItem);
          newDraftMeta[newId] = entry;
          newCurrencies[newId] = curr || 'TWD';
          newExRates[newId] = entry.exchangeRate != null ? String(entry.exchangeRate) : '1';
          if (entryType === 'investment') {
            newInvest[newId] = {
              shares: entry.shares != null ? String(entry.shares) : '',
              price: entry.marketPrice != null ? String(entry.marketPrice) : '',
              cost: entry.avgCost != null ? String(entry.avgCost) : '',
            };
          } else {
            newAmounts[newId] = entry.amount != null ? String(entry.amount) : '';
          }
        });

        setInstitutions(draftInstitutions);
        setAmounts(newAmounts);
        setCurrencies(newCurrencies);
        setExchangeRates(newExRates);
        setInvestmentData(newInvest);
        setDraftMetaByItemId(newDraftMeta);
      } else {
        setInstitutions(baseInstitutions);
      }
      
      setHasLoadedTemplates(true);
    };

    fetchTemplatesAndInitial();
  }, [initialItems, autoSyncDraft, user]);

  // Sync state initialization
  useEffect(() => {
    if (!hasLoadedTemplates || isEditing) return;
    
    const initialAmounts: Record<string, string> = { ...amounts };
    const initialCurrencies: Record<string, string> = { ...currencies };
    const initialExRates: Record<string, string> = { ...exchangeRates };
    const initialInvest: Record<string, any> = { ...investmentData };
    
    institutions.forEach(inst => {
      inst.items.forEach(item => {
        if (initialAmounts[item.id] === undefined) initialAmounts[item.id] = '';
        if (initialCurrencies[item.id] === undefined) initialCurrencies[item.id] = item.currency || (item.category === 'foreign' ? 'USD' : 'TWD');
        if (initialExRates[item.id] === undefined) initialExRates[item.id] = (item as any).exchangeRate?.toString() || '1';
        if (item.type === 'investment' && initialInvest[item.id] === undefined) {
          initialInvest[item.id] = { shares: '', price: '', cost: '' };
        }
      });
    });
    
    setAmounts(initialAmounts);
    setCurrencies(initialCurrencies);
    setExchangeRates(initialExRates);
    setInvestmentData(initialInvest);
  }, [institutions, hasLoadedTemplates]);

  const saveTemplates = async (newInsts: any[]) => {
    if (!user) return;
    try {
      // Firestore does not support undefined values, sanitize the objects
      const sanitizedInsts = JSON.parse(JSON.stringify(newInsts));
      
      await setDoc(doc(db, `users/${user.uid}/settings`, 'templates'), {
        institutions: sanitizedInsts,
        updatedAt: new Date()
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `users/${user.uid}/settings/templates`);
    }
  };

  const fetchPrices = async () => {
    setIsFetching(true);
    try {
      // 1. Collect all investment symbols, aliases and names
      const queryList: string[] = [];
      institutions.forEach(inst => {
        inst.items.forEach(item => {
          if (item.type === 'investment') {
            const eff = getEffectiveSymbol(item);
            if (eff) queryList.push(eff);
            if (item.symbol) queryList.push(item.symbol.trim());
            if (item.name) queryList.push(item.name.trim());
          }
        });
      });

      const symbols = Array.from(new Set(queryList.filter(Boolean))).join(',');

      let data: any[] = [];
      let staticPricesDate = '';
      let usedStaticFeed = false;
      try {
        const response = await fetch(`/api/prices?symbols=${encodeURIComponent(symbols)}`);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const contentType = response.headers.get('content-type') || '';
        if (!contentType.includes('application/json')) {
          throw new Error('Static host returned non-JSON');
        }
        data = await response.json();
      } catch {
        // GitHub Pages static mode: load full TWSE + TPEx + US + Crypto market feed (6,300+ symbols)
        usedStaticFeed = true;
        const feedUrls = [
          `https://raw.githubusercontent.com/xbbfox-99/Assets/prices-data/prices.json?t=${Date.now()}`,
          `./prices.json?t=${Date.now()}`,
        ];
        let feedPayload: { updatedAt?: string; prices?: Record<string, number>; names?: Record<string, string>; fx?: Record<string, number> } | null = null;
        for (const url of feedUrls) {
          try {
            const res = await fetch(url);
            if (res.ok) {
              const json = await res.json();
              if (json && json.prices) {
                feedPayload = json;
                break;
              }
            }
          } catch {
            // try next feed URL
          }
        }
        if (feedPayload?.prices) {
          if (feedPayload.updatedAt) {
            const d = new Date(feedPayload.updatedAt);
            if (!Number.isNaN(d.getTime())) {
              staticPricesDate = d.toLocaleDateString('zh-TW', { month: '2-digit', day: '2-digit' });
            }
          }
          for (const [code, price] of Object.entries(feedPayload.prices)) {
            data.push({ Code: code, ClosingPrice: price });
          }
          if (feedPayload.names) {
            for (const [stockName, code] of Object.entries(feedPayload.names)) {
              const p = feedPayload.prices[code];
              if (p != null) data.push({ Code: stockName, ClosingPrice: p });
            }
          }
          // Known aliases for CSC trust & ETFs
          if (feedPayload.prices['2002']) {
            data.push({ Code: '中鋼持股信託', ClosingPrice: feedPayload.prices['2002'] });
            data.push({ Code: '公提金', ClosingPrice: feedPayload.prices['2002'] });
            data.push({ Code: '中鋼工提金', ClosingPrice: feedPayload.prices['2002'] });
          }
          if (feedPayload.prices['009816']) {
            data.push({ Code: '凱基台灣TOP50', ClosingPrice: feedPayload.prices['009816'] });
          }
          if (feedPayload.prices['VOO']) {
            data.push({ Code: 'Vanguard S&P 500 ETF', ClosingPrice: feedPayload.prices['VOO'] });
          }
          if (feedPayload.prices['NOK']) {
            data.push({ Code: '諾基亞', ClosingPrice: feedPayload.prices['NOK'] });
          }
        }
        // Always overlay real-time Binance BTC/ETH/SOL prices on top
        await Promise.all(
          [
            { code: 'BTC', pair: 'BTCUSDT', alias: '比特幣' },
            { code: 'ETH', pair: 'ETHUSDT', alias: '以太幣' },
            { code: 'SOL', pair: 'SOLUSDT', alias: '' },
          ].map(async ({ code, pair, alias }) => {
            try {
              const r = await fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${pair}`);
              if (r.ok) {
                const j = await r.json();
                if (j?.price) {
                  data.push({ Code: code, ClosingPrice: j.price });
                  if (alias) data.push({ Code: alias, ClosingPrice: j.price });
                }
              }
            } catch {
              // ignore
            }
          })
        );
      }

      // Also refresh all foreign currency exchange rates in parallel
      const fxUpdated = await refreshAllExchangeRates(true);
      
      const priceMap: Record<string, number> = {};
      data.forEach((item: any) => {
        if (!item.ClosingPrice) return;
        const cleanPrice = String(item.ClosingPrice).replace(/,/g, '').trim();
        const p = parseFloat(cleanPrice);
        if (!isNaN(p) && p > 0) {
          if (item.Code) {
            const upper = String(item.Code).toUpperCase().trim();
            priceMap[upper] = p;
            if (upper.includes('.')) {
              priceMap[upper.split('.')[0]] = p;
            }
          }
          if (item.Name) {
            priceMap[String(item.Name).trim()] = p;
          }
        }
      });

      // Handle 00551L / 009816 alias linkage
      if (priceMap['009816']) priceMap['00551L'] = priceMap['009816'];
      if (priceMap['00551L']) priceMap['009816'] = priceMap['00551L'];

      setMarketPrices(prev => ({ ...prev, ...priceMap }));
      
      let updatedCount = 0;
      const unmatchedItems: string[] = [];
      const newInvestData = { ...investmentData };

      institutions.forEach(inst => {
        inst.items.forEach(item => {
          if (item.type === 'investment') {
            const eff = getEffectiveSymbol(item);
            const matchedPrice = 
              (eff && priceMap[eff.toUpperCase()]) ??
              (item.symbol && priceMap[item.symbol.toUpperCase().trim()]) ??
              (item.name && priceMap[item.name.trim()]);

            if (matchedPrice != null && matchedPrice > 0) {
              newInvestData[item.id] = {
                ...newInvestData[item.id],
                price: matchedPrice.toString()
              };
              updatedCount++;
            } else {
              unmatchedItems.push(item.name || item.symbol || '未命名標的');
            }
          }
        });
      });

      setInvestmentData(newInvestData);

      // User feedback
      if (updatedCount > 0) {
        const dateNote = usedStaticFeed && staticPricesDate ? `（報價日期 ${staticPricesDate}）` : '';
        const fxNote = fxUpdated > 0 ? `＋ ${fxUpdated} 筆外幣匯率` : '';
        if (unmatchedItems.length > 0) {
          toast.warning(
            `已更新 ${updatedCount} 筆市價${fxNote}${dateNote}`,
            `部分標的暫查無報價（${unmatchedItems.join(', ')}），請確認代號是否填寫。`
          );
        } else {
          toast.success(
            `市價與匯率同步完成`,
            `已更新全部 ${updatedCount} 筆投資市價${fxNote}${dateNote}！`
          );
        }
      } else if (fxUpdated > 0) {
        toast.success('外幣匯率已更新', `已更新 ${fxUpdated} 筆外幣匯率，但查無對應投資標的市價。`);
      } else {
        toast.warning(
          `未能抓取到股票市價`,
          `請確認投資標的是否填寫正確股票代號（例如：2330、0050、GOOGL、VOO 等）。`
        );
      }
    } catch (err: any) {
      console.error('Fetch error:', err);
      toast.error('市價更新異常', '伺服器連線發生暫時性問題，已保留目前數值，請稍後再試。');
    } finally {
      setIsFetching(false);
    }
  };

  const handleScreenshotButtonClick = () => {
    if (!getSavedGeminiApiKey()) {
      setApiKeyInput('');
      setShowApiKeyModal(true);
      return;
    }
    screenshotInputRef.current?.click();
  };

  const handleSaveApiKeyAndPick = async () => {
    if (!apiKeyInput.trim()) return;
    try {
      await saveGeminiApiKeyEverywhere(user?.uid, apiKeyInput.trim());
      setShowApiKeyModal(false);
      toast.success('已儲存並雲端同步金鑰', '手機與電腦之後都不用再重貼，馬上可選取截圖辨識！');
      setTimeout(() => screenshotInputRef.current?.click(), 150);
    } catch (err) {
      console.error(err);
      toast.error('儲存金鑰失敗', '請稍後再試');
    }
  };

  const handleScreenshotFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const files: File[] = Array.from(fileList);
    e.target.value = '';

    setIsParsingScreenshot(true);
    const startTs = performance.now();
    try {
      const allItems: ProjectItem[] = institutions.flatMap((inst) => inst.items);
      const { matches, newInvestments } = await parseScreenshotsWithGemini(files, allItems);
      if (matches.length === 0 && newInvestments.length === 0) {
        toast.warning(
          '未辨識到對應項目',
          '請確認截圖為國泰證券 App「庫存」畫面或清楚顯示餘額與股數的畫面。'
        );
        return;
      }

      const nextInstitutions = institutions.map((inst) => ({
        ...inst,
        items: [...inst.items],
      }));
      const itemById = new Map<string, ProjectItem>();
      const investBySymbol = new Map<string, ProjectItem>();
      nextInstitutions.forEach((inst) => {
        inst.items.forEach((it) => {
          itemById.set(it.id, it);
          if (it.type === 'investment') {
            const sym = getEffectiveSymbol(it).toUpperCase();
            if (sym) investBySymbol.set(sym, it);
          }
        });
      });

      const nextAmounts = { ...amounts };
      const nextCurrencies = { ...currencies };
      const nextExRates = { ...exchangeRates };
      const nextInvest = { ...investmentData };
      const nextNotes = { ...screenshotNotes };
      const matchedNames: string[] = [];
      const addedNames: string[] = [];
      const foreignIdsToFetch: { id: string; curr: string }[] = [];
      let updatedInvestmentCount = 0;

      for (const m of matches) {
        const target = itemById.get(m.itemId);
        if (!target) continue;
        if (target.type === 'investment') {
          updatedInvestmentCount++;
          const prevInv = nextInvest[target.id] || { shares: '', price: '', cost: '' };
          nextInvest[target.id] = {
            shares: m.shares != null ? String(m.shares) : prevInv.shares,
            price: m.marketPrice != null ? String(m.marketPrice) : prevInv.price,
            cost: m.avgCost != null ? String(m.avgCost) : prevInv.cost,
          };
        } else if (m.amount != null) {
          nextAmounts[target.id] = String(m.amount);
        }
        const curr = (m.currency || nextCurrencies[target.id] || target.currency || 'TWD').toUpperCase();
        nextCurrencies[target.id] = curr;
        if (curr !== 'TWD' && (!nextExRates[target.id] || Number(nextExRates[target.id]) <= 1)) {
          foreignIdsToFetch.push({ id: target.id, curr });
        }
        nextNotes[target.id] = m.note ? `📷 ${m.note}` : '📷 截圖辨識填入';
        matchedNames.push(target.name);
      }

      // Auto-add any stocks recognized in screenshot (e.g. Cathay Securities App) that aren't in catalog yet
      if (newInvestments.length > 0) {
        let investInstIdx = nextInstitutions.findIndex(
          (inst) => inst.id === 'inst-invest' || inst.name === '股票與投資'
        );
        if (investInstIdx < 0) {
          nextInstitutions.push({
            id: 'inst-invest',
            name: '股票與投資',
            items: [],
          });
          investInstIdx = nextInstitutions.length - 1;
        }

        for (const inv of newInvestments) {
          const sym = (inv.symbol || getEffectiveSymbol({ name: inv.name })).toUpperCase();
          const existing = sym ? investBySymbol.get(sym) : undefined;
          if (existing) {
            updatedInvestmentCount++;
            const prevInv = nextInvest[existing.id] || { shares: '', price: '', cost: '' };
            nextInvest[existing.id] = {
              shares: inv.shares != null ? String(inv.shares) : prevInv.shares,
              price: inv.marketPrice != null ? String(inv.marketPrice) : prevInv.price,
              cost: inv.avgCost != null ? String(inv.avgCost) : prevInv.cost,
            };
            nextCurrencies[existing.id] = inv.currency;
            if (inv.currency !== 'TWD' && (!nextExRates[existing.id] || Number(nextExRates[existing.id]) <= 1)) {
              foreignIdsToFetch.push({ id: existing.id, curr: inv.currency });
            }
            nextNotes[existing.id] = inv.note ? `📷 ${inv.note}` : '📷 截圖辨識填入';
            matchedNames.push(existing.name);
            continue;
          }

          const newId = `inv-${(sym || 'stk').toLowerCase().replace(/[^a-z0-9]/g, '')}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
          const newItem: ProjectItem = {
            id: newId,
            name: inv.name,
            symbol: sym || undefined,
            bank: nextInstitutions[investInstIdx].name,
            category: inv.category || 'stock',
            type: 'investment',
            currency: inv.currency,
          };
          nextInstitutions[investInstIdx].items.push(newItem);
          if (sym) investBySymbol.set(sym, newItem);

          updatedInvestmentCount++;
          nextInvest[newId] = {
            shares: inv.shares != null ? String(inv.shares) : '',
            price: inv.marketPrice != null ? String(inv.marketPrice) : '',
            cost: inv.avgCost != null ? String(inv.avgCost) : '',
          };
          nextCurrencies[newId] = inv.currency;
          nextExRates[newId] = '1';
          if (inv.currency !== 'TWD') {
            foreignIdsToFetch.push({ id: newId, curr: inv.currency });
          }
          nextNotes[newId] = inv.note ? `📷 新增・${inv.note}` : '📷 截圖自動新增持股';
          addedNames.push(sym && sym !== inv.name ? `${inv.name}(${sym})` : inv.name);
        }

        if (addedNames.length > 0) {
          setInstitutions(nextInstitutions);
          saveTemplates(nextInstitutions);
        }
      }

      setAmounts(nextAmounts);
      setCurrencies(nextCurrencies);
      setExchangeRates(nextExRates);
      setInvestmentData(nextInvest);
      setScreenshotNotes(nextNotes);

      // Automatically fetch live FX rate for any newly filled foreign-currency stocks (e.g. USD)
      if (foreignIdsToFetch.length > 0) {
        const uniqueCurrs = Array.from(new Set(foreignIdsToFetch.map((f) => f.curr)));
        const rateMap: Record<string, number> = {};
        await Promise.all(
          uniqueCurrs.map(async (curr) => {
            try {
              rateMap[curr] = await getExchangeRate(curr, 'TWD');
            } catch {
              // ignore individual rate error
            }
          })
        );
        setExchangeRates((prev) => {
          const updated = { ...prev };
          foreignIdsToFetch.forEach(({ id, curr }) => {
            if (rateMap[curr]) updated[id] = String(rateMap[curr]);
          });
          return updated;
        });
      }

      // In paged mode, jump directly to 股票與投資 when stocks were parsed so user sees them right away
      if (viewMode === 'paged' && updatedInvestmentCount > 0) {
        const investIdx = nextInstitutions.findIndex(
          (inst) => inst.id === 'inst-invest' || inst.name === '股票與投資'
        );
        if (investIdx >= 0 && investIdx !== currentInstIndex) {
          setCurrentInstIndex(investIdx);
        }
      }

      const elapsedSec = ((performance.now() - startTs) / 1000).toFixed(1);
      const summaryParts: string[] = [];
      if (matchedNames.length > 0) summaryParts.push(`更新 ${matchedNames.length} 筆`);
      if (addedNames.length > 0) summaryParts.push(`自動新增 ${addedNames.length} 筆`);
      toast.success(
        `截圖辨識完成（${summaryParts.join('、')}・${elapsedSec}秒）`,
        [...matchedNames, ...addedNames].join('、')
      );
    } catch (err: any) {
      console.error('Screenshot parse error:', err);
      if (err?.message === 'NO_API_KEY') {
        setShowApiKeyModal(true);
      } else {
        toast.error('截圖辨識失敗', err?.message || '請確認網路或 Gemini API Key 是否正確。');
      }
    } finally {
      setIsParsingScreenshot(false);
    }
  };

  const refreshAllExchangeRates = async (silent = false): Promise<number> => {
    const foreignItems: { id: string; curr: string }[] = [];
    institutions.forEach(inst => {
      inst.items.forEach((item: ProjectItem) => {
        const curr = currencies[item.id] || item.currency || 'TWD';
        if (curr !== 'TWD') {
          foreignItems.push({ id: item.id, curr });
        }
      });
    });
    if (foreignItems.length === 0) {
      if (!silent) toast.warning('無外幣項目', '目前沒有需要更新匯率的外幣項目。');
      return 0;
    }
    const uniqueCurrencies = Array.from(new Set(foreignItems.map(f => f.curr)));
    const rateMap: Record<string, number> = {};
    await Promise.all(
      uniqueCurrencies.map(async (curr) => {
        rateMap[curr] = await getExchangeRate(curr, 'TWD');
      })
    );
    setExchangeRates(prev => {
      const next = { ...prev };
      foreignItems.forEach(({ id, curr }) => {
        if (rateMap[curr]) next[id] = rateMap[curr].toString();
      });
      return next;
    });
    if (!silent) {
      const summary = uniqueCurrencies.map(c => `${c} ${rateMap[c]?.toFixed(3)}`).join(' / ');
      toast.success('匯率已更新', summary);
    }
    return foreignItems.length;
  };

  const handlePrefillFromLatest = () => {
    if (!latestSnapshotItems || latestSnapshotItems.length === 0) {
      toast.warning('尚無歷史紀錄', '目前沒有上期紀錄可供帶入。');
      return;
    }
    const byName = new Map<string, any>();
    latestSnapshotItems.forEach((it: any) => {
      if (it?.name) byName.set(String(it.name).trim(), it);
    });

    const nextInstitutions = institutions.map((inst) => ({
      ...inst,
      items: [...inst.items],
    }));
    const existingNames = new Set<string>();
    const existingSymbols = new Set<string>();
    nextInstitutions.forEach((inst) => {
      inst.items.forEach((it) => {
        existingNames.add(it.name.trim());
        if (it.type === 'investment') {
          const sym = getEffectiveSymbol(it).toUpperCase();
          if (sym) existingSymbols.add(sym);
        }
      });
    });

    // Also restore custom investments from latest snapshot (e.g. VOO, NOK) that aren't in default template
    let addedCustomCount = 0;
    let investInstIdx = nextInstitutions.findIndex(
      (inst) => inst.id === 'inst-invest' || inst.name === '股票與投資'
    );
    latestSnapshotItems.forEach((prev: any) => {
      const name = String(prev?.name || '').trim();
      if (!name || existingNames.has(name)) return;
      const isInv = prev.type === 'investment' || 'shares' in prev;
      if (!isInv) return;
      const sym = getEffectiveSymbol(prev).toUpperCase();
      if (sym && existingSymbols.has(sym)) return;
      if (investInstIdx < 0) {
        nextInstitutions.push({ id: 'inst-invest', name: '股票與投資', items: [] });
        investInstIdx = nextInstitutions.length - 1;
      }
      const newId = `prev-${(sym || 'stk').toLowerCase().replace(/[^a-z0-9]/g, '')}-${Math.random().toString(36).slice(2, 7)}`;
      nextInstitutions[investInstIdx].items.push({
        id: newId,
        name,
        symbol: sym || prev.symbol,
        bank: nextInstitutions[investInstIdx].name,
        category: prev.category || 'stock',
        type: 'investment',
        currency: prev.currency || 'TWD',
      });
      existingNames.add(name);
      if (sym) existingSymbols.add(sym);
      addedCustomCount++;
    });

    const nextAmounts = { ...amounts };
    const nextCurrencies = { ...currencies };
    const nextExRates = { ...exchangeRates };
    const nextInvest = { ...investmentData };
    let filled = 0;

    nextInstitutions.forEach((inst) => {
      inst.items.forEach((item: ProjectItem) => {
        const prev = byName.get(item.name.trim());
        if (!prev) return;
        if (item.type === 'investment') {
          nextInvest[item.id] = {
            shares: prev.shares != null ? String(prev.shares) : '',
            price: prev.marketPrice != null ? String(prev.marketPrice) : '',
            cost: prev.avgCost != null ? String(prev.avgCost) : '',
          };
        } else if (prev.amount != null) {
          nextAmounts[item.id] = String(prev.amount);
        }
        if (prev.currency) nextCurrencies[item.id] = prev.currency;
        if (prev.exchangeRate != null) nextExRates[item.id] = String(prev.exchangeRate);
        filled++;
      });
    });

    if (addedCustomCount > 0) {
      setInstitutions(nextInstitutions);
    }
    setAmounts(nextAmounts);
    setCurrencies(nextCurrencies);
    setExchangeRates(nextExRates);
    setInvestmentData(nextInvest);
    toast.success('已帶入上期數值', `已預填 ${filled} 筆項目，可直接微調後儲存。`);
  };

  const handleAmountChange = (id: string, value: string) => {
    setAmounts(prev => ({ ...prev, [id]: value }));
  };

  const handleCurrencyChange = async (id: string, value: string) => {
    setCurrencies(prev => ({ ...prev, [id]: value }));
    
    // Automatically fetch exchange rate
    if (value === 'TWD') {
      setExchangeRates(prev => ({ ...prev, [id]: '1' }));
    } else {
      setFetchingRates(prev => ({ ...prev, [id]: true }));
      try {
        const rate = await getExchangeRate(value, 'TWD');
        setExchangeRates(prev => ({ ...prev, [id]: rate.toString() }));
      } catch (err) {
        console.error('Failed to fetch rate for batch item:', err);
      } finally {
        setFetchingRates(prev => ({ ...prev, [id]: false }));
      }
    }
  };

  const handleExchangeRateChange = (id: string, value: string) => {
    setExchangeRates(prev => ({ ...prev, [id]: value }));
  };

  const handleInvestmentChange = (id: string, field: 'shares' | 'price' | 'cost', value: string) => {
    setInvestmentData(prev => ({
      ...prev,
      [id]: { ...prev[id], [field]: value }
    }));
  };

  const handleAddItem = (instId: string) => {
    const inst = institutions.find(i => i.id === instId);
    setAddingToInstId(instId);
    setNewItemName('');
    setNewItemSymbol('');
    
    // Strict typing: if it's a known investment institution, force investment.
    // Otherwise force asset/liability options.
    const isInvest = inst?.name.includes('投資') || inst?.name.includes('股票') || inst?.name.includes('證券') || inst?.name.includes('中鋼持股信託');
    setNewItemType(isInvest ? 'investment' : 'asset');
  };

  const confirmAddItem = (instId: string) => {
    if (!newItemName.trim()) {
      setAddingToInstId(null);
      return;
    }

    const instIdx = institutions.findIndex(i => i.id === instId);
    if (instIdx === -1) return;

    const newItem: ProjectItem = {
      id: "item-" + Math.random().toString(36).substr(2, 9),
      name: newItemName.trim(),
      bank: institutions[instIdx].name,
      category: 
        newItemType === 'asset' ? 'saving' : 
        newItemType === 'foreign_asset' ? 'foreign' :
        newItemType === 'investment' ? 'stock' : 
        newItemType === 'card' ? 'card' : 'loan',
      type: (newItemType === 'investment' ? 'investment' : 
             (newItemType === 'asset' || newItemType === 'foreign_asset' ? 'asset' : 'liability')) as any,
      currency: newItemType === 'foreign_asset' ? 'USD' : 'TWD'
    };

    if (newItemType === 'investment' && newItemSymbol.trim()) {
      newItem.symbol = newItemSymbol.trim();
    }

    const newInsts = [...institutions];
    const targetInst = { ...newInsts[instIdx] };
    targetInst.items = [...targetInst.items, newItem];
    newInsts[instIdx] = targetInst;
    
    setInstitutions(newInsts);
    saveTemplates(newInsts);
    
    setAddingToInstId(null);
    setNewItemName('');
    setNewItemSymbol('');
  };

  const confirmAddBank = () => {
    if (!newBankName.trim()) {
      setIsAddingBank(false);
      return;
    }
    
    const newInst = {
      id: 'inst-' + Math.random().toString(36).substr(2, 5),
      name: newBankName.trim(),
      items: [] as ProjectItem[]
    };
    const newInsts = [...institutions, newInst];
    setInstitutions(newInsts);
    saveTemplates(newInsts);
    
    setIsAddingBank(false);
    setNewBankName('');
  };

  const handleDeleteItem = (instIdx: number, itemId: string) => {
    // If we haven't clicked once yet, enter confirmation mode
    if (confirmingDelete?.itemId !== itemId) {
      setConfirmingDelete({ instIdx, itemId });
      // Reset after 3 seconds if no action
      setTimeout(() => setConfirmingDelete(prev => prev?.itemId === itemId ? null : prev), 3000);
      return;
    }

    const newInsts = [...institutions];
    const targetInst = { ...newInsts[instIdx] };
    targetInst.items = targetInst.items.filter(i => i.id !== itemId);
    newInsts[instIdx] = targetInst;
    
    setInstitutions(newInsts);
    saveTemplates(newInsts);
    setConfirmingDelete(null);
  };

  const handleDeleteBank = (instIdx: number) => {
    const instName = institutions[instIdx].name;
    if (instName === '股票與投資' || instName === '中鋼持股信託') {
      return;
    }

    if (confirmingBankDelete !== instIdx) {
      setConfirmingBankDelete(instIdx);
      setTimeout(() => setConfirmingBankDelete(prev => prev === instIdx ? null : prev), 3000);
      return;
    }

    const newInsts = [...institutions];
    newInsts.splice(instIdx, 1);
    setInstitutions(newInsts);
    saveTemplates(newInsts);
    setConfirmingBankDelete(null);
  };

  const handleReorderItems = (instIdx: number, newItems: ProjectItem[]) => {
    const newInsts = [...institutions];
    newInsts[instIdx] = { ...newInsts[instIdx], items: newItems };
    setInstitutions(newInsts);
    saveTemplates(newInsts);
  };


  const moveInst = (idx: number, direction: 'up' | 'down') => {
    const newIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (newIdx < 0 || newIdx >= institutions.length) return;
    
    const newInsts = [...institutions];
    const [moved] = newInsts.splice(idx, 1);
    newInsts.splice(newIdx, 0, moved);
    setInstitutions(newInsts);
    saveTemplates(newInsts);

    // Adjust current index if the active page was moved
    if (idx === currentInstIndex) {
      setCurrentInstIndex(newIdx);
    } else if (newIdx === currentInstIndex) {
      setCurrentInstIndex(idx);
    }
  };

  const moveItemInInst = (instIdx: number, itemIdx: number, direction: 'up' | 'down') => {
    const items = institutions[instIdx].items;
    const newIdx = direction === 'up' ? itemIdx - 1 : itemIdx + 1;
    if (newIdx < 0 || newIdx >= items.length) return;

    const newItems = [...items];
    const [moved] = newItems.splice(itemIdx, 1);
    newItems.splice(newIdx, 0, moved);
    
    handleReorderItems(instIdx, newItems);
  };

  const handleNextPage = () => {
    if (currentInstIndex < institutions.length - 1) {
      setSwipeDirection(1);
      setCurrentInstIndex(prev => prev + 1);
    }
  };

  const handlePrevPage = () => {
    if (currentInstIndex > 0) {
      setSwipeDirection(-1);
      setCurrentInstIndex(prev => prev - 1);
    }
  };

  const calculatePL = (item: ProjectItem) => {
    const data = investmentData[item.id];
    if (!data || !data.shares || !data.price || !data.cost) return null;
    const shares = Number(data.shares);
    const price = Number(data.price);
    const cost = Number(data.cost);
    if (isNaN(shares) || isNaN(price) || isNaN(shares) || isNaN(cost) || cost === 0) return null;
    
    const profit = (price - cost) * shares;
    return {
      profit,
      percent: ((price - cost) / cost) * 100
    };
  };

  const handleSaveAll = async () => {
    if (!user) return;
    
    const allItems = institutions.flatMap(inst => inst.items);
    const activeEntries = allItems.filter(item => {
      if (item.type === 'investment') {
        const data = investmentData[item.id];
        return data?.shares && data?.price;
      }
      return amounts[item.id] !== '' && !isNaN(Number(amounts[item.id]));
    });

    if (activeEntries.length === 0) {
      toast.warning('請輸入金額', '請至少輸入一項有效金額');
      return;
    }

    setLoading(true);
    try {
      const timestamp = parseDateInputToTimestamp(date);

      // If editing, find out which items were removed to delete them
      if (isEditing && initialItems) {
        const currentActiveIds = new Set(activeEntries.map(e => e.id));
        const removedItems = initialItems.filter(item => !currentActiveIds.has(item.id));
        
        const deletePromises = removedItems.map(item => {
          let path = (item as any)._collection;
          if (!path) {
            if ('shares' in item) path = 'investments';
            else if (['loan', 'card', 'investment_payable'].includes((item as any).category)) path = 'liabilities';
            else path = 'assets';
          }
          return deleteDoc(doc(db, `users/${user.uid}/${path}`, item.id));
        });
        await Promise.all(deletePromises);
      }

      const savePromises = activeEntries.map((item) => {
        let collectionPath = '';
        const payload: any = {
          userId: user.uid,
          name: item.name,
          category: item.category,
          updatedAt: timestamp,
          type: item.type,
        };

        const itemCurrency = currencies[item.id] || item.currency || 'TWD';
        const itemExchangeRate = Number(exchangeRates[item.id]) || 1;

        if (item.type === 'asset') {
          collectionPath = `users/${user.uid}/assets`;
          payload.amount = Number(amounts[item.id]);
          payload.bank = item.bank || '其他';
          payload.currency = itemCurrency;
          payload.exchangeRate = itemExchangeRate; 
        } else if (item.type === 'liability') {
          collectionPath = `users/${user.uid}/liabilities`;
          payload.amount = Number(amounts[item.id]);
          payload.bank = item.bank || '其他';
        } else if (item.type === 'investment') {
          collectionPath = `users/${user.uid}/investments`;
          payload.shares = Number(investmentData[item.id].shares);
          payload.marketPrice = Number(investmentData[item.id].price);
          payload.avgCost = Number(investmentData[item.id].cost || 0);
          payload.symbol = item.symbol || '';
          payload.amount = payload.shares * payload.marketPrice;
          payload.currency = itemCurrency; 
          payload.exchangeRate = itemExchangeRate;
          payload.bank = item.bank || '其他';
        }

        // If it's an existing item (id doesn't start with 'item-'), update it
        // Or if we are in edit mode and it was one of the initial items
        const isExisting = !isClone && isEditing && initialItems?.some(ii => ii.id === item.id);
        
        if (isExisting) {
          let path = (item as any)._collection;
          if (!path) {
            if (item.type === 'investment') path = 'investments';
            else if (item.type === 'liability') path = 'liabilities';
            else path = 'assets';
          }
          return setDoc(doc(db, `users/${user.uid}/${path}`, item.id), payload);
        } else {
          return addDoc(collection(db, collectionPath), payload);
        }
      });

      await Promise.all(savePromises);

      if (autoSyncDraft) {
        try {
          await setDoc(
            doc(db, `users/${user.uid}/settings`, 'autoSyncDraft'),
            { ...autoSyncDraft, status: 'applied', appliedAt: new Date().toISOString() },
            { merge: true }
          );
        } catch (draftErr) {
          console.warn('Could not mark autoSyncDraft as applied:', draftErr);
        }
        toast.success('已完成本月對帳單入帳', `${autoSyncDraft.month} 資產快照已同步至雲端。`);
      }

      onClose();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'batch_entry');
    } finally {
      setLoading(false);
    }
  };

  if (!hasLoadedTemplates) {
    return (
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="fixed inset-0 z-[100] bg-wabi-bg flex flex-col items-center justify-center max-w-md mx-auto"
      >
        <div className="flex flex-col items-center space-y-4">
          <div className="w-8 h-8 border-2 border-wabi-ink border-t-transparent rounded-full animate-spin" />
          <p className="text-xs text-wabi-stone tracking-widest uppercase font-serif">資料讀取中 Loading...</p>
        </div>
      </motion.div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[100] bg-wabi-bg flex flex-col max-w-md mx-auto"
    >
      {/* Header */}
      <div className="px-6 pt-10 pb-4 bg-wabi-bg/95 backdrop-blur-md sticky top-0 z-50 border-b border-wabi-accent/35">
        <div className="flex items-center justify-between mb-4">
          <div className="space-y-0.5">
            <p className="text-[9px] text-wabi-stone tracking-[0.3em] uppercase">Step {currentInstIndex + 1} of {institutions.length}</p>
            <h2 className="text-xl font-serif text-wabi-ink">
              {autoSyncDraft
                ? `${autoSyncDraft.month} 對帳單草稿檢視`
                : (isClone ? '從紀錄複製並新增' : (isEditing ? '編輯歷史紀錄' : '本期資料填報'))}
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={onClose} className="w-9 h-9 rounded-full flex items-center justify-center text-wabi-stone hover:bg-wabi-accent/20 transition-colors border border-transparent hover:border-wabi-accent/40">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="flex items-end gap-2 mb-3">
          <div className="flex-1 space-y-0.5 min-w-0">
            <label className="text-[8px] text-wabi-stone uppercase tracking-widest block px-1">結算日期 Date</label>
            <input 
              type="date" 
              value={date}
              onChange={e => setDate(e.target.value)}
              className="w-full bg-wabi-paper border border-wabi-accent/45 rounded-xl px-2.5 py-2 text-[11px] text-wabi-ink focus:outline-none shadow-sm"
            />
          </div>
          <input
            ref={screenshotInputRef}
            type="file"
            accept="image/*"
            multiple
            onChange={handleScreenshotFiles}
            className="hidden"
          />
          <button
            type="button"
            onClick={handleScreenshotButtonClick}
            disabled={isParsingScreenshot}
            className="px-2.5 py-2 bg-wabi-ink text-wabi-bg rounded-xl flex items-center gap-1 hover:opacity-90 transition-opacity disabled:opacity-50 shrink-0 shadow-sm"
            title="上傳國泰證券 App 庫存／集保／網銀截圖（可多選），AI 自動填入並新增持股"
          >
            <Camera size={12} className={isParsingScreenshot ? 'animate-pulse' : ''} />
            <span className="text-[10px] font-bold">{isParsingScreenshot ? '辨識中' : '截圖填入'}</span>
          </button>
          <button 
            type="button"
            onClick={fetchPrices}
            disabled={isFetching}
            className="px-2.5 py-2 bg-wabi-paper rounded-xl text-wabi-ink border border-wabi-accent/40 flex items-center gap-1 hover:bg-wabi-accent/20 transition-colors disabled:opacity-50 shrink-0"
            title="更新台美股即時市價與外幣匯率"
          >
            <RefreshCw size={12} className={isFetching ? 'animate-spin' : ''} />
            <span className="text-[10px] font-bold">市價/匯率</span>
          </button>
        </div>

        {/* View Mode Switcher + Quick Actions */}
        <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
          <div className="inline-flex bg-wabi-paper p-0.5 rounded-full border border-wabi-accent/40">
            <button
              type="button"
              onClick={() => setViewMode('quick')}
              className={`px-3 py-1 rounded-full text-[10px] font-semibold flex items-center gap-1 transition-all ${
                viewMode === 'quick' ? 'bg-wabi-ink text-wabi-bg shadow-sm' : 'text-wabi-stone hover:text-wabi-ink'
              }`}
            >
              <List size={10} />
              <span>單頁快填</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('paged')}
              className={`px-3 py-1 rounded-full text-[10px] font-semibold flex items-center gap-1 transition-all ${
                viewMode === 'paged' ? 'bg-wabi-ink text-wabi-bg shadow-sm' : 'text-wabi-stone hover:text-wabi-ink'
              }`}
            >
              <Layers size={10} />
              <span>分頁模式</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            {!isEditing && !autoSyncDraft && latestSnapshotItems && latestSnapshotItems.length > 0 && (
              <button
                type="button"
                onClick={handlePrefillFromLatest}
                className="px-2.5 py-1 bg-wabi-paper rounded-full text-wabi-ink border border-wabi-accent/40 flex items-center gap-1 hover:bg-wabi-accent/20 transition-colors text-[10px] font-semibold"
              >
                <Copy size={10} />
                <span>帶入上期</span>
              </button>
            )}
            {viewMode === 'quick' && Object.keys(draftMetaByItemId).length > 0 && (
              <button
                type="button"
                onClick={() => setOnlyPendingFilter(!onlyPendingFilter)}
                className={`px-2.5 py-1 rounded-full text-[10px] font-semibold border transition-colors ${
                  onlyPendingFilter
                    ? 'bg-amber-100 text-amber-800 border-amber-300'
                    : 'bg-wabi-paper text-wabi-stone border-wabi-accent/40'
                }`}
              >
                {onlyPendingFilter ? '顯示全部' : '只看待確認'}
              </button>
            )}
          </div>
        </div>

        {/* Bank Tabs Navigation (only in paged mode) */}
        {viewMode === 'paged' && (
        <div 
          ref={tabsRef} 
          className="flex items-center gap-2 overflow-x-auto no-scrollbar py-2 -mx-2 px-2 scroll-smooth"
        >
          {institutions.map((inst, i) => (
            <div
              key={inst.id}
              className="flex-shrink-0"
            >
              <button
                onClick={() => {
                  if (i === currentInstIndex) return;
                  setSwipeDirection(i > currentInstIndex ? 1 : -1);
                  setCurrentInstIndex(i);
                }}
                className={`px-4 py-2 rounded-full text-[10px] font-bold uppercase tracking-widest whitespace-nowrap transition-all duration-300 pointer-events-auto cursor-pointer ${
                  i === currentInstIndex 
                    ? 'bg-wabi-ink text-wabi-bg shadow-sm ring-1 ring-wabi-ink' 
                    : 'bg-wabi-paper text-wabi-stone border border-wabi-accent/45 hover:bg-wabi-accent/60'
                }`}
              >
                {inst.name}
              </button>
            </div>
          ))}
          <div className="flex-shrink-0">
            <button 
              onClick={() => setIsAddingBank(true)}
              className="w-8 h-8 rounded-full flex items-center justify-center text-wabi-stone bg-wabi-paper hover:bg-wabi-accent/20 transition-all border border-wabi-accent/40 border-dashed"
              title="新增分類"
            >
              <Plus size={14} />
            </button>
          </div>
        </div>
        )}
      </div>

      {/* Grouped Content - Single-Page Quick Mode OR Paginated View */}
      <div className="flex-1 overflow-hidden relative">
        {viewMode === 'quick' ? (
          <div className="absolute inset-0 overflow-y-auto px-5 py-5 space-y-5 pb-32">
            {institutions.map((inst, instIdx) => {
              const visibleItems = onlyPendingFilter
                ? inst.items.filter((it: ProjectItem) => {
                    const meta = draftMetaByItemId[it.id];
                    return !meta || meta.status !== 'synced';
                  })
                : inst.items;
              if (onlyPendingFilter && visibleItems.length === 0) return null;

              return (
                <div key={inst.id} className="space-y-2.5">
                  <div className="flex items-center justify-between px-1">
                    <div className="border-l-2 border-wabi-ink pl-2.5 flex items-center gap-2">
                      <h3 className="text-sm font-serif text-wabi-ink">{inst.name}</h3>
                      <span className="text-[9px] text-wabi-stone">{visibleItems.length} 項</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setCurrentInstIndex(instIdx);
                        setViewMode('paged');
                        handleAddItem(inst.id);
                      }}
                      className="text-[10px] text-wabi-stone hover:text-wabi-ink flex items-center gap-0.5 px-2 py-0.5 rounded-full border border-wabi-accent/30 bg-wabi-paper"
                    >
                      <Plus size={10} />
                      <span>新增</span>
                    </button>
                  </div>
                  <div className="bg-wabi-paper/60 p-3 rounded-3xl border border-wabi-accent/15 shadow-sm space-y-3">
                    {visibleItems.map((item: ProjectItem, itemIdx: number) => (
                      <BankItem
                        key={item.id}
                        item={item}
                        instIdx={instIdx}
                        itemIdx={itemIdx}
                        totalItems={inst.items.length}
                        amounts={amounts}
                        currencies={currencies}
                        exchangeRates={exchangeRates}
                        investmentData={investmentData}
                        marketPrices={marketPrices}
                        confirmingDelete={confirmingDelete}
                        handleAmountChange={handleAmountChange}
                        handleCurrencyChange={handleCurrencyChange}
                        handleExchangeRateChange={handleExchangeRateChange}
                        handleInvestmentChange={handleInvestmentChange}
                        handleDeleteItem={handleDeleteItem}
                        onMove={(idx, dir) => moveItemInInst(instIdx, idx, dir)}
                        calculatePL={calculatePL}
                        fetchingRates={fetchingRates}
                        draftMeta={draftMetaByItemId[item.id]}
                        screenshotNote={screenshotNotes[item.id]}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
            <button
              type="button"
              onClick={() => setIsAddingBank(true)}
              className="w-full py-3 rounded-2xl border border-dashed border-wabi-accent/50 text-xs text-wabi-stone hover:text-wabi-ink hover:bg-wabi-paper transition-colors flex items-center justify-center gap-1.5"
            >
              <Plus size={14} />
              <span>新增機構 / 銀行分類</span>
            </button>
          </div>
        ) : (
        <AnimatePresence initial={false} custom={swipeDirection} mode="wait">
          {institutions.length > 0 && currentInstIndex < institutions.length && (
            <motion.div 
              key={institutions[currentInstIndex].id}
              custom={swipeDirection}
              initial={{ opacity: 0, x: swipeDirection * 150 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: swipeDirection * -150 }}
              transition={{ type: 'spring', damping: 30, stiffness: 400, mass: 0.8 }}
              className="absolute inset-0 overflow-y-auto px-6 py-6"
              drag="x"
              dragConstraints={{ left: 0, right: 0 }}
              dragElastic={0.05}
              onDragEnd={(e, info) => {
                if (info.offset.x > 80 && currentInstIndex > 0) {
                  handlePrevPage();
                } else if (info.offset.x < -80 && currentInstIndex < institutions.length - 1) {
                  handleNextPage();
                }
              }}
            >
              {(() => {
                const inst = institutions[currentInstIndex];
                const instIdx = currentInstIndex;
                return (
                  <div className="space-y-4 pb-32">
                    <div className="flex items-center justify-between group/title">
                      <div className="flex items-center gap-2">
                        <div className="flex flex-col gap-1 opacity-100 md:opacity-0 md:group-hover/title:opacity-100 transition-opacity">
                          <button onClick={() => moveInst(instIdx, 'up')} className="text-wabi-stone/30 hover:text-wabi-ink cursor-pointer">
                            <ChevronUp size={10} />
                          </button>
                          <button onClick={() => moveInst(instIdx, 'down')} className="text-wabi-stone/30 hover:text-wabi-ink cursor-pointer">
                            <ChevronDown size={10} />
                          </button>
                        </div>
                        <div className="border-l-2 border-wabi-ink pl-3">
                          <h3 className="text-base font-serif text-wabi-ink">{inst.name}</h3>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {inst.name !== '股票與投資' && inst.name !== '中鋼持股信託' && (
                          <button 
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteBank(instIdx);
                            }}
                            className={`px-3 h-8 rounded-full flex items-center justify-center transition-all gap-2 ${
                              confirmingBankDelete === instIdx 
                                ? 'bg-rose-500/80 text-white w-auto ring-1 ring-rose-300 opacity-100' 
                                : 'text-rose-400/60 opacity-100 md:opacity-0 md:group-hover/title:opacity-100 hover:text-rose-600 hover:bg-rose-50'
                            }`}
                          >
                            <Trash2 size={confirmingBankDelete === instIdx ? 12 : 14} />
                            {confirmingBankDelete === instIdx && <span className="text-[10px] font-bold">移除分類？</span>}
                          </button>
                        )}
                        <button 
                          onClick={() => handleAddItem(inst.id)}
                          className="w-8 h-8 rounded-full flex items-center justify-center text-wabi-ink bg-wabi-paper shadow-sm border border-wabi-accent/20 hover:scale-110 active:scale-95 transition-all"
                        >
                          <Plus size={14} />
                        </button>
                      </div>
                    </div>

                      <div className="bg-wabi-paper/50 p-4 rounded-3xl border border-wabi-accent/10 shadow-sm min-h-[300px]">
                        {inst.items.length === 0 ? (
                          <div className="flex flex-col items-center justify-center py-20 text-center space-y-4">
                            <div className="w-12 h-12 rounded-full bg-wabi-paper flex items-center justify-center text-wabi-stone/30">
                              <Landmark size={24} />
                            </div>
                            <div className="space-y-1">
                              <p className="text-xs text-wabi-stone">尚未新增任何填報項目</p>
                              <button 
                                onClick={() => handleAddItem(inst.id)}
                                className="text-[10px] text-wabi-ink font-bold uppercase tracking-widest hover:underline"
                              >
                                立即新增第一個項目
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="space-y-4">
                            {inst.items.map((item, itemIdx) => (
                              <BankItem 
                                key={item.id} 
                                item={item} 
                                instIdx={instIdx}
                                itemIdx={itemIdx}
                                totalItems={inst.items.length}
                                amounts={amounts}
                                currencies={currencies}
                                exchangeRates={exchangeRates}
                                investmentData={investmentData}
                                marketPrices={marketPrices}
                                confirmingDelete={confirmingDelete}
                                handleAmountChange={handleAmountChange}
                                handleCurrencyChange={handleCurrencyChange}
                                handleExchangeRateChange={handleExchangeRateChange}
                                handleInvestmentChange={handleInvestmentChange}
                                handleDeleteItem={handleDeleteItem}
                                onMove={(idx, dir) => moveItemInInst(instIdx, idx, dir)}
                                calculatePL={calculatePL}
                                fetchingRates={fetchingRates}
                                draftMeta={draftMetaByItemId[item.id]}
                                screenshotNote={screenshotNotes[item.id]}
                              />
                            ))}
                          </div>
                        )}

                      <AnimatePresence>
                        {addingToInstId === inst.id && (
                          <motion.div 
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: 'auto' }}
                            exit={{ opacity: 0, height: 0 }}
                            className="pt-6 border-t border-wabi-accent/5 overflow-hidden"
                          >
                            <div className="space-y-4 bg-wabi-bg/30 p-4 rounded-2xl border border-wabi-accent/5">
                                <div className="grid grid-cols-2 gap-2 mb-2">
                                  {newItemType === 'investment' ? (
                                    <div className="col-span-2 py-3 text-[10px] uppercase tracking-widest rounded-xl border text-center bg-wabi-ink text-wabi-paper border-wabi-ink font-bold shadow-sm">
                                      新增投資項目 (美股/台股/基金)
                                    </div>
                                  ) : (
                                    <>
                                      <button 
                                        type="button"
                                        onClick={() => setNewItemType('asset')}
                                        className={`py-3 text-[10px] uppercase tracking-widest rounded-xl border transition-all ${newItemType === 'asset' ? 'bg-wabi-ink text-wabi-bg border-wabi-ink font-bold shadow-md' : 'bg-wabi-paper text-wabi-stone border-wabi-accent/10 hover:bg-wabi-accent/20'}`}
                                      >
                                        資產
                                      </button>
                                      <button 
                                        type="button"
                                        onClick={() => setNewItemType('foreign_asset')}
                                        className={`py-3 text-[10px] uppercase tracking-widest rounded-xl border transition-all ${newItemType === 'foreign_asset' ? 'bg-wabi-ink text-wabi-bg border-wabi-ink font-bold shadow-md' : 'bg-wabi-paper text-wabi-stone border-wabi-accent/10 hover:bg-wabi-accent/20'}`}
                                      >
                                        外幣資產
                                      </button>
                                      <button 
                                        type="button"
                                        onClick={() => setNewItemType('card')}
                                        className={`py-3 text-[10px] uppercase tracking-widest rounded-xl border transition-all ${newItemType === 'card' ? 'bg-wabi-ink text-wabi-bg border-wabi-ink font-bold shadow-md' : 'bg-wabi-paper text-wabi-stone border-wabi-accent/10 hover:bg-wabi-accent/20'}`}
                                      >
                                        卡費
                                      </button>
                                      <button 
                                        type="button"
                                        onClick={() => setNewItemType('liability')}
                                        className={`py-3 text-[10px] uppercase tracking-widest rounded-xl border transition-all ${newItemType === 'liability' ? 'bg-wabi-ink text-wabi-bg border-wabi-ink font-bold shadow-md' : 'bg-wabi-paper text-wabi-stone border-wabi-accent/10 hover:bg-wabi-accent/20'}`}
                                      >
                                        負債
                                      </button>
                                    </>
                                  )}
                                </div>
                              
                              <div className="space-y-3">
                                <input 
                                  autoFocus
                                  placeholder="請輸入項目名稱 (如：薪資帳戶)"
                                  value={newItemName}
                                  onChange={e => setNewItemName(e.target.value)}
                                  className="w-full bg-wabi-paper px-4 py-2 text-xs rounded-xl border border-wabi-accent/20 outline-none text-wabi-ink"
                                />
                                {newItemType === 'investment' && (
                                  <input 
                                    placeholder="股票代碼 (如：2330)"
                                    value={newItemSymbol}
                                    onChange={e => setNewItemSymbol(e.target.value)}
                                    className="w-full bg-wabi-paper px-4 py-2 text-xs rounded-xl border border-wabi-accent/20 outline-none text-wabi-ink"
                                  />
                                )}
                                <div className="flex gap-2">
                                  <button 
                                    onClick={() => confirmAddItem(inst.id)}
                                    className="flex-1 bg-wabi-ink text-wabi-paper py-3 rounded-xl text-xs font-medium"
                                  >
                                    確認新增
                                  </button>
                                  <button 
                                    onClick={() => setAddingToInstId(null)}
                                    className="px-4 py-3 bg-wabi-paper text-wabi-stone rounded-xl text-xs font-medium"
                                  >
                                    取消
                                  </button>
                                </div>
                              </div>
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  </div>
                );
              })()}
            </motion.div>
          )}
        </AnimatePresence>
        )}

        {/* Gemini API Key Setup Modal for Screenshot AI */}
        <AnimatePresence>
          {showApiKeyModal && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 z-50 bg-wabi-bg/95 flex items-center justify-center p-6 backdrop-blur-sm"
            >
              <motion.div
                initial={{ opacity: 0, scale: 0.92 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.92 }}
                className="w-full max-w-sm bg-wabi-paper rounded-[2rem] border border-wabi-accent/25 shadow-2xl p-6 space-y-4"
              >
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[10px] text-wabi-stone uppercase tracking-[0.2em] font-semibold">
                    <KeyRound size={12} />
                    <span>Gemini Vision Setup</span>
                  </div>
                  <h4 className="text-lg font-serif text-wabi-ink">設定免費 Gemini API Key</h4>
                  <p className="text-[11px] text-wabi-stone leading-relaxed">
                    截圖辨識功能使用您自己的 Gemini API Key（僅存於此裝置瀏覽器，不上傳伺服器）。可至{' '}
                    <a
                      href="https://aistudio.google.com/apikey"
                      target="_blank"
                      rel="noreferrer"
                      className="text-wabi-ink underline font-medium"
                    >
                      Google AI Studio
                    </a>{' '}
                    免費取得一組金鑰貼入即可。
                  </p>
                </div>
                <input
                  autoFocus
                  type="password"
                  placeholder="AIzaSy..."
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleSaveApiKeyAndPick()}
                  className="w-full bg-wabi-bg px-4 py-3 rounded-xl border border-wabi-accent/30 outline-none text-xs text-wabi-ink font-mono"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleSaveApiKeyAndPick}
                    disabled={!apiKeyInput.trim()}
                    className="flex-1 bg-wabi-ink text-wabi-bg py-3 rounded-xl text-xs font-semibold disabled:opacity-30"
                  >
                    儲存並選取截圖
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowApiKeyModal(false)}
                    className="px-5 py-3 bg-wabi-bg text-wabi-stone rounded-xl text-xs font-semibold"
                  >
                    取消
                  </button>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Global Modals/Overlays inside content for z-index purposes */}
        <AnimatePresence>
          {isAddingBank && (
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 z-50 bg-wabi-bg/95 flex items-center justify-center p-8 backdrop-blur-sm"
            >
              <motion.div 
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.9 }}
                className="w-full max-w-sm bg-wabi-paper rounded-[2rem] border border-wabi-accent/20 shadow-2xl p-8 space-y-6"
              >
                <div className="space-y-2">
                  <p className="text-[10px] text-wabi-stone uppercase tracking-[0.3em] font-semibold">New Group</p>
                  <h4 className="text-xl font-serif text-wabi-ink">新增機構 / 銀行分類</h4>
                </div>
                <input 
                  autoFocus
                  placeholder="如：渣打銀行、富邦證券..."
                  value={newBankName}
                  onChange={e => setNewBankName(e.target.value)}
                  className="w-full bg-wabi-bg px-6 py-4 rounded-2xl border border-wabi-accent/20 outline-none text-sm focus:border-wabi-ink text-wabi-ink transition-colors"
                  onKeyDown={e => e.key === 'Enter' && confirmAddBank()}
                />
                <div className="flex gap-3">
                  <button 
                    onClick={confirmAddBank}
                    className="flex-1 bg-wabi-ink text-white py-4 rounded-2xl text-xs font-semibold shadow-lg active:scale-95 transition-transform"
                  >
                    存入
                  </button>
                  <button 
                    onClick={() => setIsAddingBank(false)}
                    className="px-8 py-4 bg-wabi-paper text-wabi-stone rounded-2xl text-xs font-semibold hover:bg-white border border-wabi-accent/5 transition-colors"
                  >
                    取消
                  </button>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Footer Navigation */}
      <div className="px-10 py-6 bg-gradient-to-t from-wabi-bg via-wabi-bg/90 to-transparent sticky bottom-0 z-20 flex flex-col items-center">
        <button
          disabled={loading}
          onClick={handleSaveAll}
          className="w-auto px-12 py-4 bg-wabi-ink text-wabi-bg rounded-full text-xs font-bold uppercase tracking-[0.2em] shadow-lg hover:scale-[1.02] active:scale-95 transition-all disabled:opacity-30 flex items-center justify-center gap-2"
        >
          {loading ? '儲存中...' : (isClone ? '確認複製並儲存' : (isEditing ? '更新此份紀錄' : '確認儲存全部'))}
        </button>
      </div>
    </motion.div>
  );
};
