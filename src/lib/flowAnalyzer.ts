import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { Asset, Liability, Investment } from '../types';
import { getSavedGeminiApiKey } from './screenshotParser';
import { getLocalDateKey } from './dateUtils';

export interface FlowAccountItem {
  key: string;
  name: string;
  bank: string;
  kind: 'cash' | 'investment' | 'liability';
  category: string;
  currency: string;
  prevTwd: number;
  currTwd: number;
  /** Positive always means net worth increased */
  netImpact: number;
  /** For investments: capital put in (+) or withdrawn (-) */
  capitalFlowTwd: number;
  /** For investments & foreign cash: pure price / FX valuation impact */
  marketEffectTwd: number;
  prevShares?: number;
  currShares?: number;
  sharesDelta?: number;
  reasonTag: string;
  reasonDetail: string;
  tone: 'positive' | 'negative' | 'neutral' | 'transfer';
}

export interface PeriodFlowReport {
  fromDate: string;
  toDate: string;
  prevNetWorth: number;
  currNetWorth: number;
  netWorthDelta: number;
  /** Pure bank/cash native balance delta (excluding FX on foreign deposits) */
  cashFlowTwd: number;
  /** Active stock/crypto net buy (+) or net sell (-) */
  investCapitalFlowTwd: number;
  /** Positive = paid off loan/card; negative = debt increased */
  debtPaydownTwd: number;
  /** Stock/crypto market price changes + foreign currency FX changes */
  marketAndFxTwd: number;
  /** Exact personal net savings = cashFlow + investCapitalFlow + debtPaydown (= netWorthDelta - marketAndFx) */
  realSavingsTwd: number;
  /** Loan-only paydown (+) vs credit card / other payable delta */
  loanPaydownTwd: number;
  cardDeltaTwd: number;
  headline: string;
  transferInsight: string | null;
  items: FlowAccountItem[];
}

function getDateKey(item: { updatedAt?: any }): string | null {
  const key = getLocalDateKey(item?.updatedAt);
  return key || null;
}

export function extractSnapshotDates(
  assets: Asset[],
  liabilities: Liability[],
  investments: Investment[]
): string[] {
  const set = new Set<string>();
  [...assets, ...liabilities, ...investments].forEach((it) => {
    const k = getDateKey(it);
    if (k) set.add(k);
  });
  return Array.from(set).sort((a, b) => b.localeCompare(a));
}

function fmtTwd(n: number): string {
  const abs = Math.round(Math.abs(n)).toLocaleString('zh-TW');
  return `${n >= 0 ? '+' : '-'}NT$${abs}`;
}

function fmtPlain(n: number): string {
  return `NT$${Math.round(Math.abs(n)).toLocaleString('zh-TW')}`;
}

function fmtShares(n: number): string {
  const abs = Math.abs(n);
  if (Number.isInteger(abs)) return `${n >= 0 ? '+' : '-'}${abs.toLocaleString('zh-TW')}`;
  return `${n >= 0 ? '+' : '-'}${Number(abs.toFixed(4))}`;
}

export function analyzePeriodFlow(
  assets: Asset[],
  liabilities: Liability[],
  investments: Investment[],
  fromDate: string,
  toDate: string
): PeriodFlowReport {
  const sliceOf = <T extends { updatedAt?: any }>(arr: T[], dateKey: string) =>
    arr.filter((it) => getDateKey(it) === dateKey);

  const prevAssets = sliceOf(assets, fromDate);
  const currAssets = sliceOf(assets, toDate);
  const prevLiabs = sliceOf(liabilities, fromDate);
  const currLiabs = sliceOf(liabilities, toDate);
  const prevInvs = sliceOf(investments, fromDate);
  const currInvs = sliceOf(investments, toDate);

  // Aggregate by normalized name within each slice in case of duplicate rows on same day
  type CashAgg = { name: string; bank: string; category: string; currency: string; native: number; rate: number; twd: number };
  const aggCash = (list: Asset[]) => {
    const map = new Map<string, CashAgg>();
    for (const a of list) {
      const name = (a.name || '').trim();
      if (!name) continue;
      const rate = Number(a.exchangeRate || 1);
      const native = Number(a.amount || 0);
      const twd = native * rate;
      const prev = map.get(name);
      if (prev) {
        prev.native += native;
        prev.twd += twd;
      } else {
        map.set(name, {
          name,
          bank: a.bank || '',
          category: a.category || 'saving',
          currency: a.currency || 'TWD',
          native,
          rate,
          twd,
        });
      }
    }
    return map;
  };

  type LiabAgg = { name: string; bank: string; category: string; currency: string; twd: number };
  const aggLiab = (list: Liability[]) => {
    const map = new Map<string, LiabAgg>();
    for (const l of list) {
      const lAny = l as any;
      const name = (l.name || '').trim();
      if (!name) continue;
      const twd = Number(l.amount || 0) * Number(lAny.exchangeRate || 1);
      const prev = map.get(name);
      if (prev) {
        prev.twd += twd;
      } else {
        map.set(name, {
          name,
          bank: lAny.bank || '',
          category: l.category || 'other',
          currency: lAny.currency || 'TWD',
          twd,
        });
      }
    }
    return map;
  };

  type InvAgg = {
    name: string;
    bank: string;
    category: string;
    currency: string;
    shares: number;
    costTwd: number;
    valueTwd: number;
  };
  const aggInv = (list: Investment[]) => {
    const map = new Map<string, InvAgg>();
    for (const inv of list) {
      const name = (inv.name || '').trim();
      if (!name) continue;
      const rate = Number(inv.exchangeRate || 1);
      const shares = Number(inv.shares || 0);
      const costTwd = shares * Number(inv.avgCost || 0) * rate;
      const valueTwd = shares * Number(inv.marketPrice || 0) * rate;
      const prev = map.get(name);
      if (prev) {
        prev.shares += shares;
        prev.costTwd += costTwd;
        prev.valueTwd += valueTwd;
      } else {
        map.set(name, {
          name,
          bank: (inv as any).bank || '股票與投資',
          category: inv.category || 'stock',
          currency: inv.currency || 'TWD',
          shares,
          costTwd,
          valueTwd,
        });
      }
    }
    return map;
  };

  const prevCashMap = aggCash(prevAssets);
  const currCashMap = aggCash(currAssets);
  const prevLiabMap = aggLiab(prevLiabs);
  const currLiabMap = aggLiab(currLiabs);
  const prevInvMap = aggInv(prevInvs);
  const currInvMap = aggInv(currInvs);

  const items: FlowAccountItem[] = [];

  // 1. Investments first so we know total capital invested when inferring bank cash outflow reasons
  let investCapitalFlowTwd = 0;
  let investMarketTwd = 0;
  const invNames = new Set([...prevInvMap.keys(), ...currInvMap.keys()]);

  for (const name of invNames) {
    const prev = prevInvMap.get(name);
    const curr = currInvMap.get(name);
    const prevTwd = prev?.valueTwd || 0;
    const currTwd = curr?.valueTwd || 0;
    const prevCost = prev?.costTwd || 0;
    const currCost = curr?.costTwd || 0;
    const prevShares = prev?.shares || 0;
    const currShares = curr?.shares || 0;
    const sharesDelta = currShares - prevShares;
    const netImpact = currTwd - prevTwd;

    let capitalFlowTwd = 0;
    if (Math.abs(sharesDelta) < 1e-6) {
      capitalFlowTwd = 0;
    } else if (prevShares === 0 && currShares > 0) {
      capitalFlowTwd = currCost > 0 ? currCost : currTwd;
    } else if (prevShares > 0 && currShares === 0) {
      capitalFlowTwd = -(prevCost > 0 ? prevCost : prevTwd);
    } else if (prevCost > 0 && currCost > 0) {
      capitalFlowTwd = currCost - prevCost;
    } else {
      const unitVal = currShares > 0 ? currTwd / currShares : prevShares > 0 ? prevTwd / prevShares : 0;
      capitalFlowTwd = sharesDelta * unitVal;
    }

    const marketEffectTwd = netImpact - capitalFlowTwd;
    investCapitalFlowTwd += capitalFlowTwd;
    investMarketTwd += marketEffectTwd;

    if (Math.abs(netImpact) < 1 && Math.abs(sharesDelta) < 1e-6) continue;

    let reasonTag = '市價波動';
    let reasonDetail = '';
    let tone: FlowAccountItem['tone'] = netImpact >= 0 ? 'positive' : 'negative';

    if (prevShares === 0 && currShares > 0) {
      reasonTag = '新買入持股';
      reasonDetail = `新增 ${Number(currShares.toFixed(4))} 股（投入成本約 ${fmtPlain(capitalFlowTwd)}）`;
      tone = 'transfer';
    } else if (prevShares > 0 && currShares === 0) {
      reasonTag = '清倉／移出';
      reasonDetail = `原持有 ${Number(prevShares.toFixed(4))} 股已無餘額`;
      tone = 'transfer';
    } else if (sharesDelta > 1e-6) {
      reasonTag = '加碼／定期定額';
      reasonDetail = `股數 ${fmtShares(sharesDelta)}（投入約 ${fmtPlain(capitalFlowTwd)}，市價貢獻 ${fmtTwd(marketEffectTwd)}）`;
      tone = 'transfer';
    } else if (sharesDelta < -1e-6) {
      reasonTag = '減碼賣出';
      reasonDetail = `股數 ${fmtShares(sharesDelta)}（收回約 ${fmtPlain(capitalFlowTwd)}，市價貢獻 ${fmtTwd(marketEffectTwd)}）`;
      tone = 'transfer';
    } else if (marketEffectTwd >= 0) {
      reasonTag = '股價／匯率上漲';
      reasonDetail = `股數未變（${Number(currShares.toFixed(4))} 股），純粹市價與匯率推升`;
      tone = 'positive';
    } else {
      reasonTag = '股價／匯率回檔';
      reasonDetail = `股數未變（${Number(currShares.toFixed(4))} 股），純粹市價與匯率回落`;
      tone = 'negative';
    }

    items.push({
      key: `investment:${name}`,
      name,
      bank: curr?.bank || prev?.bank || '股票與投資',
      kind: 'investment',
      category: curr?.category || prev?.category || 'stock',
      currency: curr?.currency || prev?.currency || 'TWD',
      prevTwd,
      currTwd,
      netImpact,
      capitalFlowTwd,
      marketEffectTwd,
      prevShares,
      currShares,
      sharesDelta,
      reasonTag,
      reasonDetail,
      tone,
    });
  }

  // 2. Liabilities next so we know which banks had loan/card repayments
  let debtPaydownTwd = 0;
  let loanPaydownTwd = 0;
  let cardDeltaTwd = 0;
  const banksWithDebtPaydown = new Set<string>();
  const liabNames = new Set([...prevLiabMap.keys(), ...currLiabMap.keys()]);

  for (const name of liabNames) {
    const prev = prevLiabMap.get(name);
    const curr = currLiabMap.get(name);
    const prevTwd = prev?.twd || 0;
    const currTwd = curr?.twd || 0;
    // Liability decreasing = positive impact on net worth
    const netImpact = prevTwd - currTwd;
    const category = curr?.category || prev?.category || 'other';
    const bank = curr?.bank || prev?.bank || '';

    debtPaydownTwd += netImpact;
    if (category === 'loan') loanPaydownTwd += netImpact;
    if (category === 'card') cardDeltaTwd += currTwd - prevTwd;
    if (netImpact > 500 && bank) banksWithDebtPaydown.add(bank);

    if (Math.abs(netImpact) < 1) continue;

    let reasonTag = netImpact > 0 ? '負債減少' : '負債增加';
    let reasonDetail = '';
    let tone: FlowAccountItem['tone'] = netImpact > 0 ? 'positive' : 'negative';

    if (category === 'loan') {
      reasonTag = netImpact > 0 ? '貸款本金償還' : '新增貸款餘額';
      reasonDetail = netImpact > 0
        ? `本金減少 ${fmtPlain(netImpact)}，直接拉高淨資產`
        : `貸款餘額增加 ${fmtPlain(netImpact)}`;
      tone = netImpact > 0 ? 'transfer' : 'negative';
    } else if (category === 'card') {
      reasonTag = netImpact > 0 ? '卡費下降／已繳款' : '本期刷卡增加';
      reasonDetail = netImpact > 0
        ? `未繳卡費較上期少 ${fmtPlain(netImpact)}`
        : `本期卡費較上期多出 ${fmtPlain(netImpact)}`;
    } else {
      reasonTag = netImpact > 0 ? '應付款減少' : '應付款增加';
      reasonDetail = `餘額變動 ${fmtTwd(currTwd - prevTwd)}`;
    }

    items.push({
      key: `liability:${name}`,
      name,
      bank,
      kind: 'liability',
      category,
      currency: curr?.currency || prev?.currency || 'TWD',
      prevTwd,
      currTwd,
      netImpact,
      capitalFlowTwd: 0,
      marketEffectTwd: 0,
      reasonTag,
      reasonDetail,
      tone,
    });
  }

  // 3. Cash / Bank deposits (splitting FX effect on foreign accounts)
  let cashFlowTwd = 0;
  let foreignCashFxTwd = 0;
  const cashNames = new Set([...prevCashMap.keys(), ...currCashMap.keys()]);
  const brokerageBanks = new Set(['國泰世華', '台新銀行', '永豐銀行']);

  for (const name of cashNames) {
    const prev = prevCashMap.get(name);
    const curr = currCashMap.get(name);
    const prevTwd = prev?.twd || 0;
    const currTwd = curr?.twd || 0;
    const netImpact = currTwd - prevTwd;
    const bank = curr?.bank || prev?.bank || '';
    const currency = curr?.currency || prev?.currency || 'TWD';
    const category = curr?.category || prev?.category || 'saving';

    let fxEffect = 0;
    if (currency !== 'TWD' && prev && curr && prev.rate > 0 && curr.rate > 0) {
      fxEffect = prev.native * (curr.rate - prev.rate);
    }
    const nativeFlow = netImpact - fxEffect;
    cashFlowTwd += nativeFlow;
    foreignCashFxTwd += fxEffect;

    if (Math.abs(netImpact) < 1) continue;

    let reasonTag = netImpact >= 0 ? '薪資／資金入帳' : '日常支出／轉出';
    let reasonDetail = '';
    let tone: FlowAccountItem['tone'] = netImpact >= 0 ? 'positive' : 'negative';

    if (currency !== 'TWD' && Math.abs(fxEffect) > Math.abs(nativeFlow) * 0.5 && Math.abs(fxEffect) >= 100) {
      reasonTag = fxEffect >= 0 ? '外幣匯率升值' : '外幣匯率波動';
      reasonDetail = `匯率貢獻 ${fmtTwd(fxEffect)}，原幣進出約 ${fmtTwd(nativeFlow)}`;
      tone = fxEffect >= 0 ? 'positive' : 'negative';
    } else if (netImpact > 0) {
      reasonTag = netImpact >= 30000 ? '薪資／大額入帳' : '資金入帳／儲蓄';
      reasonDetail = `帳戶淨增加 ${fmtPlain(netImpact)}`;
      tone = 'positive';
    } else {
      // Negative cash flow — infer whether likely moved to stocks or debt payment
      const outAmt = Math.abs(netImpact);
      if (investCapitalFlowTwd >= 3000 && brokerageBanks.has(bank) && outAmt >= 3000) {
        reasonTag = '交割買股／生活支出';
        reasonDetail = `同期股票淨投入 ${fmtPlain(investCapitalFlowTwd)}，部分資金可能轉入投資`;
        tone = 'transfer';
      } else if (banksWithDebtPaydown.has(bank)) {
        reasonTag = '繳納卡費／貸款扣款';
        reasonDetail = `同機構負債同期下降，資金可能用於還款或繳卡費`;
        tone = 'transfer';
      } else if (outAmt >= 15000) {
        reasonTag = '較大額支出／轉帳';
        reasonDetail = `帳戶減少 ${fmtPlain(outAmt)}，可點擊右側備註記錄用途`;
        tone = 'negative';
      } else {
        reasonTag = '生活支出／轉出';
        reasonDetail = `帳戶減少 ${fmtPlain(outAmt)}`;
        tone = 'negative';
      }
    }

    items.push({
      key: `cash:${name}`,
      name,
      bank,
      kind: 'cash',
      category,
      currency,
      prevTwd,
      currTwd,
      netImpact,
      capitalFlowTwd: 0,
      marketEffectTwd: fxEffect,
      reasonTag,
      reasonDetail,
      tone,
    });
  }

  const prevNetWorth =
    Array.from(prevCashMap.values()).reduce((s, a) => s + a.twd, 0) +
    Array.from(prevInvMap.values()).reduce((s, i) => s + i.valueTwd, 0) -
    Array.from(prevLiabMap.values()).reduce((s, l) => s + l.twd, 0);

  const currNetWorth =
    Array.from(currCashMap.values()).reduce((s, a) => s + a.twd, 0) +
    Array.from(currInvMap.values()).reduce((s, i) => s + i.valueTwd, 0) -
    Array.from(currLiabMap.values()).reduce((s, l) => s + l.twd, 0);

  const netWorthDelta = currNetWorth - prevNetWorth;
  const marketAndFxTwd = investMarketTwd + foreignCashFxTwd;
  const realSavingsTwd = cashFlowTwd + investCapitalFlowTwd + debtPaydownTwd;

  // Sort items by absolute net impact descending
  items.sort((a, b) => Math.abs(b.netImpact) - Math.abs(a.netImpact));

  // Build plain-Chinese headline & transfer insight
  let headline = '';
  if (Math.abs(netWorthDelta) < 100) {
    headline = `這段期間淨資產幾乎持平（${fmtTwd(netWorthDelta)}）。`;
  } else if (netWorthDelta > 0) {
    if (realSavingsTwd > 0 && marketAndFxTwd > 0) {
      const mainDriver = realSavingsTwd >= marketAndFxTwd ? '個人實質儲蓄' : '投資市場上漲';
      headline = `淨資產成長 ${fmtPlain(netWorthDelta)}，主要由「${mainDriver}」帶動（實質存下 ${fmtPlain(realSavingsTwd)}、市場貢獻 ${fmtTwd(marketAndFxTwd)}）。`;
    } else if (realSavingsTwd > 0 && marketAndFxTwd <= 0) {
      headline = `淨資產逆勢成長 ${fmtPlain(netWorthDelta)}！雖然市場回檔 ${fmtPlain(marketAndFxTwd)}，但您靠實質儲蓄存下 ${fmtPlain(realSavingsTwd)} 補回並推升總資產。`;
    } else {
      headline = `淨資產成長 ${fmtPlain(netWorthDelta)}，主要來自市場漲勢貢獻 ${fmtPlain(marketAndFxTwd)}（扣掉市價波動後，本期實質收支為 ${fmtTwd(realSavingsTwd)}）。`;
    }
  } else {
    if (marketAndFxTwd < 0 && realSavingsTwd >= 0) {
      headline = `淨資產減少 ${fmtPlain(netWorthDelta)}，其實您這期仍有實質存下 ${fmtPlain(realSavingsTwd)}，下滑完全是因股價／匯率短期回檔（${fmtTwd(marketAndFxTwd)}）。`;
    } else if (realSavingsTwd < 0 && marketAndFxTwd >= 0) {
      headline = `淨資產減少 ${fmtPlain(netWorthDelta)}，主要是本期現金支出或卡費增加（實質收支 ${fmtTwd(realSavingsTwd)}），市場上漲（${fmtTwd(marketAndFxTwd)}）幫忙緩衝了一部分。`;
    } else {
      headline = `淨資產減少 ${fmtPlain(netWorthDelta)}，受「實質收支 ${fmtTwd(realSavingsTwd)}」與「市場波動 ${fmtTwd(marketAndFxTwd)}」雙重影響。`;
    }
  }

  let transferInsight: string | null = null;
  if (cashFlowTwd < -3000 && (investCapitalFlowTwd > 3000 || debtPaydownTwd > 3000)) {
    const parts: string[] = [];
    if (investCapitalFlowTwd > 3000) parts.push(`加碼投資約 ${fmtPlain(investCapitalFlowTwd)}`);
    if (debtPaydownTwd > 3000) parts.push(`償還負債約 ${fmtPlain(debtPaydownTwd)}`);
    transferInsight = `銀行存款雖減少 ${fmtPlain(cashFlowTwd)}，但同期有 ${parts.join('、')}，屬於「資金搬家／資產配置」而非純消費花掉。`;
  }

  return {
    fromDate,
    toDate,
    prevNetWorth,
    currNetWorth,
    netWorthDelta,
    cashFlowTwd,
    investCapitalFlowTwd,
    debtPaydownTwd,
    marketAndFxTwd,
    realSavingsTwd,
    loanPaydownTwd,
    cardDeltaTwd,
    headline,
    transferInsight,
    items,
  };
}

export async function analyzeFlowWithGemini(
  report: PeriodFlowReport,
  userNotes: Record<string, string>
): Promise<string> {
  const apiKey = getSavedGeminiApiKey();
  if (!apiKey) {
    throw new Error('NO_API_KEY');
  }

  const ai = new GoogleGenAI({ apiKey });

  const compactPayload = {
    period: `${report.fromDate} → ${report.toDate}`,
    netWorthDelta: Math.round(report.netWorthDelta),
    realSavings: Math.round(report.realSavingsTwd),
    marketAndFx: Math.round(report.marketAndFxTwd),
    cashFlow: Math.round(report.cashFlowTwd),
    investCapitalFlow: Math.round(report.investCapitalFlowTwd),
    debtPaydown: Math.round(report.debtPaydownTwd),
    loanPaydown: Math.round(report.loanPaydownTwd),
    cardDelta: Math.round(report.cardDeltaTwd),
    topMovers: report.items.slice(0, 14).map((it) => ({
      name: it.name,
      bank: it.bank,
      kind: it.kind,
      prev: Math.round(it.prevTwd),
      curr: Math.round(it.currTwd),
      impact: Math.round(it.netImpact),
      autoReason: it.reasonTag,
      userNote: userNotes[`${report.fromDate}_${report.toDate}|${it.key}`] || undefined,
    })),
  };

  const prompt = `你是親切、敏銳的個人財務顧問。請根據以下兩期資產快照的結構化變動數據，用繁體中文給使用者一份簡短、白話、直擊重點的「資金流動原因分析」。
金額單位皆為新台幣（NT$）。

數據：
${JSON.stringify(compactPayload)}

請輸出 4 個精簡重點（總字數 220 字內，每點用「• 」開頭，不要 Markdown 標題）：
• 資金主軸：一句話講清楚這段期間錢從哪裡來、主要流向哪裡（把現金減少跟買股／還債串起來看）。
• 儲蓄與市場拆解：點出「自己存下來的錢」與「市場漲跌」各佔多少角色。
• 異常或重點帳戶：點出變動最大的 2～3 個帳戶或卡費（若有 userNote 請直接結合解讀）。
• 下期小建議：一個具體可執行的小提醒（例如留足扣款現金、留意某張卡費或加碼節奏）。`;

  const attempts: Array<{ model: string; thinkingConfig?: any }> = [
    { model: 'gemini-3.5-flash', thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } },
    { model: 'gemini-3.5-flash-lite', thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } },
    { model: 'gemini-flash-latest', thinkingConfig: { thinkingBudget: 0 } },
  ];

  let lastErr: any = null;
  for (const attempt of attempts) {
    try {
      const res = await ai.models.generateContent({
        model: attempt.model,
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        config: {
          temperature: 0.3,
          ...(attempt.thinkingConfig ? { thinkingConfig: attempt.thinkingConfig } : {}),
        },
      });
      const text = (res.text || '').trim();
      if (text) return text;
    } catch (err: any) {
      lastErr = err;
      const msg = String(err?.message || '');
      if (attempt.thinkingConfig && (msg.includes('thinking') || msg.includes('Thinking'))) {
        try {
          const retryRes = await ai.models.generateContent({
            model: attempt.model,
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            config: { temperature: 0.3 },
          });
          const retryText = (retryRes.text || '').trim();
          if (retryText) return retryText;
        } catch (retryErr: any) {
          lastErr = retryErr;
        }
      }
      if (err?.status === 404 || msg.includes('404') || msg.includes('no longer available') || msg.includes('not found')) {
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new Error('AI 分析失敗');
}
