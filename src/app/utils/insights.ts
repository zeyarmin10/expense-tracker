/**
 * Small, plain-language facts about the user's spending, computed on the
 * device from records already loaded. Calendar months, whatever period the
 * dashboard shows, so "this month" always means the same thing.
 */

export interface InsightExpense {
  date: string;
  category?: string;
  itemName?: string;
  totalCost?: number;
}

export interface InsightIncome {
  date: string;
  amount?: number;
}

export interface InsightBudget {
  type?: string;
  period?: string;
  category?: string;
  amount?: number;
}

export type Insight =
  | { kind: 'pace-over'; projected: number; budget: number }
  | { kind: 'pace-ok'; projected: number; budget: number }
  | { kind: 'category-up'; category: string; pct: number }
  | { kind: 'category-down'; category: string; pct: number }
  | { kind: 'biggest'; name: string; amount: number };

export interface MonthlyRecap {
  /** 'YYYY-MM' of the month the recap is about. */
  month: string;
  income: number;
  expense: number;
  /** Income minus spending; negative when more went out. */
  saved: number;
  topCategories: { name: string; amount: number }[];
  /** Total monthly budget, 0 when there was none. */
  budget: number;
}

/** First days of a month that show the recap of the month before. */
export const RECAP_DAYS = 5;

/** Ignore changes smaller than this (percent), and categories that are tiny. */
const MIN_CHANGE_PCT = 20;
const MIN_SHARE_OF_MONTH = 0.1;
/** Pace needs a few days of data before it means anything. */
const MIN_PACE_DAY = 5;

export function monthKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export function previousMonthKey(date: Date): string {
  return monthKey(new Date(date.getFullYear(), date.getMonth() - 1, 1));
}

function daysInMonth(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
}

function sumByCategory(expenses: InsightExpense[], uncategorized: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of expenses) {
    const name = e.category || uncategorized;
    out.set(name, (out.get(name) || 0) + (e.totalCost || 0));
  }
  return out;
}

/**
 * The month's budget the way the dashboard counts it: an "All" budget wins,
 * otherwise the category budgets add up.
 */
export function monthlyBudget(budgets: InsightBudget[], month: string): number {
  let all = 0;
  let parts = 0;
  for (const b of budgets) {
    if (b.type !== 'monthly' || !b.period?.startsWith(month)) continue;
    if (b.category === 'all') all += b.amount || 0;
    else parts += b.amount || 0;
  }
  return all > 0 ? all : parts;
}

/**
 * Up to `limit` insights, most useful first: going over budget, a category
 * that grew, the biggest expense, a category that shrank, then being on track.
 */
export function computeInsights(
  expenses: InsightExpense[],
  budgets: InsightBudget[],
  now: Date,
  uncategorized: string,
  limit = 2,
): Insight[] {
  const thisMonth = monthKey(now);
  const lastMonth = previousMonthKey(now);
  const day = now.getDate();
  const current = expenses.filter(e => e.date?.startsWith(thisMonth) && Number(e.date.slice(8, 10)) <= day);
  const spent = current.reduce((s, e) => s + (e.totalCost || 0), 0);
  if (!current.length || spent <= 0) return [];

  const found: Insight[] = [];

  // Pace: where this month ends up if spending keeps the same daily rate.
  const budget = monthlyBudget(budgets, thisMonth);
  let pace: Insight | null = null;
  if (budget > 0 && day >= MIN_PACE_DAY) {
    const projected = Math.round((spent / day) * daysInMonth(now));
    pace = projected > budget
      ? { kind: 'pace-over', projected, budget }
      : { kind: 'pace-ok', projected, budget };
  }
  if (pace?.kind === 'pace-over') found.push(pace);

  // Category change against the same days of last month, so day 10 is
  // compared with days 1–10, not with a whole month.
  const lastSameDays = expenses.filter(e => {
    if (!e.date?.startsWith(lastMonth)) return false;
    return Number(e.date.slice(8, 10)) <= day;
  });
  const now$ = sumByCategory(current, uncategorized);
  const before = sumByCategory(lastSameDays, uncategorized);
  let up: Insight | null = null;
  let down: Insight | null = null;
  let upGrowth = 0;
  let downDrop = 0;
  for (const [name, amount] of now$) {
    const prev = before.get(name) || 0;
    if (prev <= 0 || amount < spent * MIN_SHARE_OF_MONTH) continue;
    const pct = Math.round(((amount - prev) / prev) * 100);
    if (pct >= MIN_CHANGE_PCT && amount - prev > upGrowth) {
      upGrowth = amount - prev;
      up = { kind: 'category-up', category: name, pct };
    }
  }
  for (const [name, prev] of before) {
    const amount = now$.get(name) || 0;
    if (prev < spent * MIN_SHARE_OF_MONTH) continue;
    const pct = Math.round(((prev - amount) / prev) * 100);
    if (pct >= MIN_CHANGE_PCT && pct < 100 && prev - amount > downDrop) {
      downDrop = prev - amount;
      down = { kind: 'category-down', category: name, pct };
    }
  }
  if (up) found.push(up);

  // Biggest single expense, once there are a few to compare.
  if (current.length >= 3) {
    const top = current.reduce((a, b) => ((b.totalCost || 0) > (a.totalCost || 0) ? b : a));
    found.push({ kind: 'biggest', name: top.itemName || top.category || uncategorized, amount: top.totalCost || 0 });
  }
  if (down) found.push(down);
  if (pace?.kind === 'pace-ok') found.push(pace);

  return found.slice(0, limit);
}

/** Last month in numbers, or null when it had no records. */
export function computeRecap(
  expenses: InsightExpense[],
  incomes: InsightIncome[],
  budgets: InsightBudget[],
  now: Date,
  uncategorized: string,
): MonthlyRecap | null {
  const month = previousMonthKey(now);
  const monthExpenses = expenses.filter(e => e.date?.startsWith(month));
  const expense = monthExpenses.reduce((s, e) => s + (e.totalCost || 0), 0);
  const income = incomes.filter(i => i.date?.startsWith(month)).reduce((s, i) => s + (i.amount || 0), 0);
  if (expense <= 0 && income <= 0) return null;
  const topCategories = [...sumByCategory(monthExpenses, uncategorized).entries()]
    .filter(([, amount]) => amount > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, amount]) => ({ name, amount }));
  return {
    month,
    income,
    expense,
    saved: income - expense,
    topCategories,
    budget: monthlyBudget(budgets, month),
  };
}
