/**
 * Faster entry for the personal Expense form, derived from history only (no
 * stored data): the expenses a person adds again and again ("Tea · 1,500",
 * "Bus fare · 800"), and the category they last used for an item name.
 */

export interface FrequentEntry {
  category: string;
  /** '' when the expense had no name of its own (it fell back to the category). */
  itemName: string;
  amount: number;
  count: number;
  lastDate: string;
}

interface ExpenseLike {
  date?: string;
  category?: string;
  itemName?: string;
  totalCost?: number;
  recurringId?: string;
  lineItems?: unknown[];
}

/** History window and limits. */
const WINDOW_DAYS = 60;
const MAX_ENTRIES = 6;
/** Once is a one-off; twice is a habit worth a shortcut. */
const MIN_COUNT = 2;

function dateKeyDaysAgo(days: number, from = new Date()): string {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() - days, 12);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The submit fallback stores the category as the name when none was typed: treat that as no name. */
function ownName(e: ExpenseLike): string {
  const name = (e.itemName || '').trim();
  return name === '-' || name === (e.category || '').trim() ? '' : name;
}

/**
 * Up to 6 name + category + amount combinations used at least twice in the
 * last 60 days, most used first (then most recent). Repeating entries are left
 * out: they already add themselves. Only categories that still exist count.
 */
export function buildFrequentEntries(
  expenses: readonly ExpenseLike[],
  knownCategories: ReadonlySet<string>,
  today = new Date(),
): FrequentEntry[] {
  const since = dateKeyDaysAgo(WINDOW_DAYS, today);
  const byKey = new Map<string, FrequentEntry>();
  for (const e of expenses) {
    const date = (e.date || '').slice(0, 10);
    const category = (e.category || '').trim();
    const amount = Number(e.totalCost) || 0;
    if (!date || date < since || !category || amount <= 0 || e.recurringId || e.lineItems?.length) continue;
    if (knownCategories.size && !knownCategories.has(category)) continue;
    const itemName = ownName(e);
    const key = `${category}\u0000${itemName.toLowerCase()}\u0000${amount}`;
    const entry = byKey.get(key);
    if (entry) {
      entry.count += 1;
      if (date > entry.lastDate) entry.lastDate = date;
    } else {
      byKey.set(key, { category, itemName, amount, count: 1, lastDate: date });
    }
  }
  return [...byKey.values()]
    .filter(e => e.count >= MIN_COUNT)
    .sort((a, b) => b.count - a.count || b.lastDate.localeCompare(a.lastDate))
    .slice(0, MAX_ENTRIES);
}

/** Lower-cased item name → the category it was last saved with. */
export function buildNameCategoryMap(
  expenses: readonly ExpenseLike[],
  knownCategories: ReadonlySet<string>,
): Map<string, string> {
  const latest = new Map<string, { category: string; date: string }>();
  for (const e of expenses) {
    const name = ownName(e).toLowerCase();
    const category = (e.category || '').trim();
    if (!name || !category) continue;
    if (knownCategories.size && !knownCategories.has(category)) continue;
    const date = (e.date || '').slice(0, 10);
    const seen = latest.get(name);
    if (!seen || date >= seen.date) latest.set(name, { category, date });
  }
  return new Map([...latest].map(([name, v]) => [name, v.category]));
}

/** How far back category use counts for the form's quick category tiles. */
const CATEGORY_WINDOW_DAYS = 90;

/**
 * Categories for the form's quick tiles: the most used in the last 90 days
 * first, then the rest in their own order, so a new user still sees tiles.
 */
export function buildTopCategories(
  expenses: readonly ExpenseLike[],
  categoryOrder: readonly string[],
  limit: number,
  today = new Date(),
): string[] {
  const known = new Set(categoryOrder);
  const since = dateKeyDaysAgo(CATEGORY_WINDOW_DAYS, today);
  const counts = new Map<string, number>();
  for (const e of expenses) {
    const category = (e.category || '').trim();
    if (!known.has(category) || (e.date || '').slice(0, 10) < since) continue;
    counts.set(category, (counts.get(category) || 0) + 1);
  }
  const used = [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)!);
  const rest = categoryOrder.filter(name => !counts.has(name));
  return [...used, ...rest].slice(0, limit);
}
