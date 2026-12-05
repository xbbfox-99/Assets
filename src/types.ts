export type AssetCategory = 'saving' | 'term_deposit' | 'liquid' | 'foreign';
export type LiabilityCategory = 'loan' | 'card' | 'investment_payable';
export type InvestmentCategory = 'stock' | 'crypto' | 'fund';

export interface Asset {
  id: string;
  userId: string;
  name: string;
  category: AssetCategory;
  bank: string;
  amount: number;
  currency: string;
  exchangeRate: number;
  updatedAt: any;
  type?: 'asset';
}

export interface Liability {
  id: string;
  userId: string;
  name: string;
  category: LiabilityCategory;
  amount: number;
  dueDate?: string;
  updatedAt: any;
  type?: 'liability';
}

export interface Investment {
  id: string;
  userId: string;
  name: string;
  symbol: string;
  category: InvestmentCategory;
  shares: number;
  avgCost: number;
  marketPrice: number;
  currency?: string;
  exchangeRate?: number;
  updatedAt: any;
  type?: 'investment';
}

export interface Reminder {
  id: string;
  userId: string;
  name: string;
  day: string;
  note?: string;
}

export interface AutoSyncDraftItem {
  name: string;
  bank: string;
  type: 'asset' | 'liability' | 'investment';
  amount?: number | null;
  shares?: number | null;
  avgCost?: number | null;
  marketPrice?: number | null;
  currency?: string;
  exchangeRate?: number;
  status: 'synced' | 'carryover' | 'error';
  source: string;
  statementDate?: string;
  confidence?: string;
}

export interface AutoSyncReportEntry {
  sourceKey: string;
  sourceLabel: string;
  status: string;
  message: string;
  statementDate?: string;
  matchedItems?: string[];
}

export interface AutoSyncDraft {
  month: string;
  targetDate: string;
  windowStart?: string;
  windowEnd?: string;
  syncedAt: string;
  status: 'pending_review' | 'applied';
  items: Record<string, AutoSyncDraftItem>;
  reports?: AutoSyncReportEntry[];
  summary?: {
    syncedCount?: number;
    carryoverCount?: number;
    needsAttentionCount?: number;
  };
}
