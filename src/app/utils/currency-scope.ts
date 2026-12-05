/**
 * Money is never added across currencies. Every record keeps the currency it
 * was saved in, and a screen only counts records in the profile's current
 * currency.
 *
 * Two rules, depending on the collection's history:
 * - Expenses, incomes and budgets have always stored `currency`, and the
 *   Dashboard and Expense Overview match it exactly. Use filterExactCurrency
 *   so every screen agrees with those two.
 * - Wallets, transfers, debts, goals and recurring rules only got `currency`
 *   on 2026-12-05. Their older records have none and count as the current
 *   currency. Use filterByCurrency / isInCurrency.
 *
 * Apply them where each collection is read, so every screen built on top of
 * the stream gets the same answer.
 */
export function isInCurrency(recordCurrency: string | null | undefined, current: string | null | undefined): boolean {
  return !recordCurrency || !current || recordCurrency === current;
}

export function filterByCurrency<T extends { currency?: string | null }>(list: T[], current: string | null | undefined): T[] {
  return list.filter(r => isInCurrency(r.currency, current));
}

/** Expenses, incomes and budgets: the record's currency must equal the profile's. */
export function filterExactCurrency<T extends { currency?: string | null }>(list: T[], current: string | null | undefined): T[] {
  return current ? list.filter(r => r.currency === current) : list;
}
