import React, { useState } from 'react';
import { Asset, Liability, Investment } from '../types';
import { Trash2, Calendar, Check, X, Copy } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { getLocalDateKey } from '../lib/dateUtils';

interface BatchHistoryListProps {
  title: string;
  items: (Asset | Liability | Investment)[];
  type: 'asset' | 'liability' | 'investment';
  onDeleteBatch: (items: (Asset | Liability | Investment)[]) => void;
  onEditBatch: (items: (Asset | Liability | Investment)[]) => void;
  onDuplicateBatch: (items: (Asset | Liability | Investment)[]) => void;
  hideBalances?: boolean;
}

export const BatchHistoryList: React.FC<BatchHistoryListProps> = ({ 
  title, 
  items, 
  type, 
  onDeleteBatch,
  onEditBatch,
  onDuplicateBatch,
  hideBalances = false
}) => {
  const [confirmingTs, setConfirmingTs] = useState<number | null>(null);

  const formatCurrency = (amt: number) => {
    if (hideBalances) return '•••••';
    return new Intl.NumberFormat('zh-TW', { style: 'currency', currency: 'TWD', maximumFractionDigits: 0 }).format(amt);
  };

  const formatDate = (timestamp: any) => {
    if (!timestamp) return 'Unknown Date';
    const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
    return date.toLocaleDateString('zh-TW', { year: 'numeric', month: '2-digit', day: '2-digit' });
  };

  const getExactTimestamp = (timestamp: any) => {
    if (!timestamp) return 0;
    const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
    return date.getTime();
  };

  // Group items by date (YYYY-MM-DD)
  interface BatchGroup {
    dateStr: string;
    timestamp: any; // Keep one for sorting
    total: number;
    items: (Asset | Liability | Investment)[];
  }

  const groups = items.reduce((acc, item) => {
    const dateStr = getLocalDateKey(item.updatedAt);
    if (!dateStr) return acc;

    if (!acc[dateStr]) {
      acc[dateStr] = {
        dateStr,
        timestamp: item.updatedAt,
        total: 0,
        items: []
      };
    }
    
    let amount = 0;
    const isLiability = item.type === 'liability' || (['loan', 'card', 'investment_payable'].includes((item as any).category));
    const rate = ('exchangeRate' in item ? Number((item as any).exchangeRate) : 1) || 1;
    
    if ('amount' in item) {
      amount = Number(item.amount || 0) * rate;
    } else if (('marketPrice' in item || 'price' in item) && 'shares' in item) {
      const price = Number((item as any).marketPrice || (item as any).price || 0);
      amount = price * Number(item.shares || 0) * rate;
    }
    
    if (isLiability) {
      acc[dateStr].total -= amount;
    } else {
      acc[dateStr].total += amount;
    }
    acc[dateStr].items.push(item);
    return acc;
  }, {} as Record<string, BatchGroup>);

  // Convert to array and sort by date descending
  const sortedBatches = (Object.values(groups) as BatchGroup[]).sort((a, b) => {
    return b.dateStr.localeCompare(a.dateStr);
  });

  return (
    <div className="space-y-6">
      <div className="space-y-0.5">
        <p className="text-[10px] text-wabi-stone uppercase tracking-[0.2em]">{type} History</p>
        <h2 className="text-2xl font-serif text-wabi-ink">{title}</h2>
      </div>

      <div className="space-y-3">
        {sortedBatches.length === 0 ? (
          <div className="py-20 text-center space-y-4">
            <div className="w-12 h-12 rounded-full border border-dashed border-wabi-accent/30 mx-auto flex items-center justify-center text-wabi-accent/30">
              <Calendar size={20} />
            </div>
            <p className="text-xs text-wabi-stone font-sans">尚無歷史紀錄</p>
          </div>
        ) : (
          sortedBatches.map((batch, idx) => {
            const isConfirming = confirmingTs === idx;

            return (
              <motion.div
                key={batch.dateStr}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: idx * 0.05 }}
                onClick={() => onEditBatch(batch.items)}
                className="bg-wabi-paper rounded-2xl border border-wabi-accent/40 flex flex-col group overflow-hidden relative cursor-pointer hover:border-wabi-accent/85 transition-all shadow-sm hover:shadow-md"
              >
                <div className="p-4 flex items-center justify-between">
                  <div className="flex items-center gap-4">
                    <div className="w-10 h-10 rounded-full bg-wabi-bg flex items-center justify-center text-wabi-stone border border-wabi-accent/30">
                      <Calendar size={18} strokeWidth={1.5} />
                    </div>
                    <div className="flex items-center gap-2">
                      <div>
                        <p className="text-[10px] font-sans text-wabi-stone uppercase tracking-widest leading-none mb-1">記錄日期</p>
                        <p className="text-base font-serif text-wabi-ink">{formatDate(batch.timestamp)}</p>
                      </div>
                      <div className="w-px h-8 bg-wabi-accent/40 mx-1" />
                      <div>
                        <p className="text-[10px] font-sans text-wabi-stone uppercase tracking-widest leading-none mb-1">淨資產</p>
                        <p className={`text-base font-bold tabular-nums ${batch.total >= 0 ? 'text-wabi-up' : 'text-wabi-down'}`}>
                          {formatCurrency(batch.total)}
                        </p>
                      </div>
                    </div>
                  </div>
                  
                  <div className="flex items-center gap-2 relative z-20">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onDuplicateBatch(batch.items);
                      }}
                      className="p-2 text-wabi-stone hover:text-wabi-ink hover:bg-wabi-bg rounded-full transition-all"
                      title="複製此紀錄"
                    >
                      <Copy size={18} />
                    </button>

                    <AnimatePresence mode="wait">
                      {isConfirming ? (
                        <motion.div 
                          key="confirm"
                          initial={{ opacity: 0, x: 20 }}
                          animate={{ opacity: 1, x: 0 }}
                          exit={{ opacity: 0, x: 20 }}
                          className="flex items-center gap-2"
                        >
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteBatch(batch.items);
                              setConfirmingTs(null);
                            }}
                            className="bg-rose-500 text-white px-3 py-1.5 rounded-full text-[10px] font-bold shadow-sm hover:bg-rose-600 transition-colors whitespace-nowrap"
                          >
                            確定刪除
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmingTs(null);
                            }}
                            className="p-1.5 text-wabi-stone hover:bg-wabi-bg rounded-full"
                          >
                            <X size={16} />
                          </button>
                        </motion.div>
                      ) : (
                        <motion.button 
                          key="trash"
                          initial={{ opacity: 0, scale: 0.8 }}
                          animate={{ opacity: 1, scale: 1 }}
                          exit={{ opacity: 0, scale: 0.8 }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmingTs(idx);
                          }}
                          className="p-2 text-red-400 hover:text-red-600 hover:bg-red-50 rounded-full transition-all"
                        >
                          <Trash2 size={18} />
                        </motion.button>
                      )}
                    </AnimatePresence>
                  </div>
                </div>
              </motion.div>
            );
          })
        )}
      </div>
    </div>
  );
};
