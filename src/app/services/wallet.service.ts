import { Injectable, inject } from '@angular/core';
import { child, listVal } from '@angular/fire/database';
import { Observable, combineLatest, firstValueFrom, from, of } from 'rxjs';
import { catchError, distinctUntilChanged, map, shareReplay, startWith, switchMap } from 'rxjs/operators';
import { AuthService } from './auth';
import { SpaceCollection, SpaceDataService } from './space-data.service';
import { isPersonalContext, UserProfile } from './user-data';
import { PersonalOfflineDataService } from './personal-offline-data.service';
import { NetworkService } from './network.service';
import { GuardedWriteService } from './guarded-write.service';
import { OfflineStoreService } from './offline-store.service';
import { ExpenseService, ServiceIExpense } from './expense';
import { IncomeService, ServiceIIncome } from './income';
import { filterByCurrency, filterExactCurrency, isInCurrency } from '../utils/currency-scope';
import { Debt, DebtService } from './debt.service';

export type WalletType = 'cash' | 'mobile' | 'bank' | 'other';

export interface Wallet {
  id: string;
  name: string;
  type: WalletType;
  openingBalance: number;
  order: number;
  archived?: boolean;
  /**
   * Currency of openingBalance (the profile currency when last saved). In
   * another currency the opening balance counts as 0; see utils/currency-scope.
   */
  currency?: string | null;
  createdAt?: string;
  updatedAt?: string;
  /** Set only on the built-in Cash wallet, which can't be archived or deleted. */
  isDefault?: boolean;
}

/**
 * A move of money that is neither an expense nor an income. `kind:
 * 'transfer'` has both sides; an `'adjustment'` (fixing the shown balance to
 * match real life) has only `toWalletId` (money added) or only
 * `fromWalletId` (money removed).
 */
export interface WalletTransfer {
  id: string;
  kind: 'transfer' | 'adjustment';
  fromWalletId: string | null;
  toWalletId: string | null;
  amount: number;
  date: string;
  note?: string;
  /** Profile currency when saved; see utils/currency-scope. */
  currency?: string | null;
  createdAt?: string;
}

export interface WalletBalance {
  wallet: Wallet;
  balance: number;
  /** Expenses, incomes and transfers that touch this wallet. */
  movementCount: number;
  /**
   * Some record in any currency points at this wallet, so it can only be
   * archived, not deleted. movementCount counts only the current currency.
   */
  inUse: boolean;
}

export interface WalletMovement {
  id: string;
  date: string;
  createdAt?: string;
  kind: 'expense' | 'income' | 'transferIn' | 'transferOut' | 'adjustment'
    | 'debtLent' | 'debtBorrowed' | 'debtRepaidToMe' | 'debtRepaidByMe';
  /** Signed: positive adds to the wallet, negative takes from it. */
  amount: number;
  title: string;
  /** For a transfer: the wallet on the other side. */
  otherWalletId?: string | null;
}

export interface WalletLedgerData {
  wallets: Wallet[];
  expenses: ServiceIExpense[];
  incomes: ServiceIIncome[];
  transfers: WalletTransfer[];
  debts: Debt[];
}

/**
 * Records saved before wallets existed (and every record saved while the
 * user has only one wallet) carry no walletId: they belong to this one.
 * Using a fixed id means the Cash wallet needs no migration and no record
 * until the user renames it or sets an opening balance.
 */
export const DEFAULT_WALLET_ID = 'cash';

const LAST_WALLET_KEY = 'kw.lastWalletId';

/**
 * The wallet a record really counts toward. One with no walletId, or
 * pointing at a deleted wallet, counts toward Cash, so money never silently
 * disappears. Balances and the wallet filters must agree on this.
 */
export function resolveWalletId(id: string | null | undefined, knownIds: ReadonlySet<string>): string {
  return id && knownIds.has(id) ? id : DEFAULT_WALLET_ID;
}

/**
 * Wallets (cash, KBZPay, bank…) for the personal space. Balances are derived
 * from the records every time — opening balance + incomes − expenses ±
 * transfers ± debts — never stored, so they can't drift from the history.
 */
@Injectable({ providedIn: 'root' })
export class WalletService {
  private authService = inject(AuthService);
  private spaceDataService = inject(SpaceDataService);
  private personalOfflineData = inject(PersonalOfflineDataService);
  private network = inject(NetworkService);
  private guardedWrite = inject(GuardedWriteService);
  private offlineStore = inject(OfflineStoreService);
  private expenseService = inject(ExpenseService);
  private incomeService = inject(IncomeService);
  private debtService = inject(DebtService);

  private readonly personalProfile$ = this.authService.userProfile$.pipe(
    map(profile => (profile?.uid && isPersonalContext(profile) ? profile : null)),
    distinctUntilChanged((a, b) => (a?.uid ?? null) === (b?.uid ?? null)
      && (a?.personalSpaceId ?? null) === (b?.personalSpaceId ?? null)
      && (a?.currency ?? null) === (b?.currency ?? null)),
  );

  /** Every wallet, archived ones included, sorted. Always contains the Cash wallet. Empty outside a personal space. */
  readonly wallets$: Observable<Wallet[]> = combineLatest([this.personalProfile$, this.network.isOnline$]).pipe(
    switchMap(([profile]) => profile
      ? this.readCollection<Wallet>(profile, 'wallets').pipe(map(records => records.map(w =>
        isInCurrency(w.currency, profile.currency) ? w : { ...w, openingBalance: 0 })))
      : of(null)),
    map(records => records === null ? [] : this.withDefaultWallet(records)),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  readonly activeWallets$: Observable<Wallet[]> = this.wallets$.pipe(
    map(wallets => wallets.filter(w => !w.archived)),
  );

  /** Every transfer and adjustment in every currency; only for wallet usage, never for totals. */
  private readonly allTransfers$: Observable<{ currency: string | null; list: WalletTransfer[] }> =
    combineLatest([this.personalProfile$, this.network.isOnline$]).pipe(
      switchMap(([profile]) => profile
        ? this.readCollection<WalletTransfer>(profile, 'transfers').pipe(map(list => ({ currency: profile.currency || null, list })))
        : of({ currency: null, list: [] as WalletTransfer[] })),
      shareReplay({ bufferSize: 1, refCount: true }),
    );

  readonly transfers$: Observable<WalletTransfer[]> = this.allTransfers$.pipe(
    map(({ currency, list }) => filterByCurrency(list, currency)
      .map(t => ({ ...t, amount: Number(t.amount) || 0 }))
      .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''))),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  /** Balance of every wallet (archived ones too) plus the records behind them. */
  readonly ledger$: Observable<{ balances: WalletBalance[]; data: WalletLedgerData }> =
    this.personalProfile$.pipe(
      switchMap(profile => {
        if (!profile) {
          return of({ balances: [], data: { wallets: [], expenses: [], incomes: [], transfers: [], debts: [] } });
        }
        return combineLatest([
          this.wallets$,
          this.expenseService.getExpenses(),
          this.incomeService.getIncomes(),
          this.transfers$,
          this.debtService.debts$,
          this.allTransfers$,
          this.debtService.allDebts$,
        ]).pipe(
          map(([wallets, expenses, incomes, transfers, debts, allTransfers, allDebts]) => {
            // Only records in the profile's currency, the same rule as the
            // Dashboard and Expense Overview: after a currency change, old MMK
            // amounts added to a USD balance made it meaningless.
            const data: WalletLedgerData = {
              wallets,
              expenses: filterExactCurrency(expenses, profile.currency),
              incomes: filterExactCurrency(incomes, profile.currency),
              transfers,
              debts,
            };
            const inUse = this.walletIdsInUse(expenses, incomes, allTransfers.list, allDebts);
            return { balances: this.computeBalances(data, inUse), data };
          }),
        );
      }),
      shareReplay({ bufferSize: 1, refCount: true }),
    );

  readonly balances$: Observable<WalletBalance[]> = this.ledger$.pipe(map(l => l.balances));

  computeBalances(data: WalletLedgerData, inUse: ReadonlySet<string> = new Set()): WalletBalance[] {
    const totals = new Map<string, { balance: number; count: number }>(
      data.wallets.map(w => [w.id, { balance: Number(w.openingBalance) || 0, count: 0 }]),
    );
    for (const entry of this.entries(data)) {
      const total = totals.get(entry.walletId);
      if (!total) continue;
      total.balance += entry.amount;
      total.count += 1;
    }
    return data.wallets.map(wallet => ({
      wallet,
      balance: totals.get(wallet.id)?.balance ?? 0,
      movementCount: totals.get(wallet.id)?.count ?? 0,
      inUse: inUse.has(wallet.id) || (totals.get(wallet.id)?.count ?? 0) > 0,
    }));
  }

  /** Wallet ids any record points at, in every currency. */
  private walletIdsInUse(
    expenses: { walletId?: string | null }[],
    incomes: { walletId?: string | null }[],
    transfers: WalletTransfer[],
    debts: Debt[],
  ): Set<string> {
    const ids = new Set<string>();
    const add = (id: string | null | undefined) => { if (id) ids.add(id); };
    expenses.forEach(e => add(e.walletId));
    incomes.forEach(i => add(i.walletId));
    transfers.forEach(t => { add(t.fromWalletId); add(t.toWalletId); });
    debts.forEach(d => {
      add(d.walletId);
      Object.values(d.payments || {}).forEach(p => add(p.walletId));
    });
    return ids;
  }

  /** Newest first. */
  movementsFor(walletId: string, data: WalletLedgerData): WalletMovement[] {
    return this.entries(data)
      .filter(e => e.walletId === walletId)
      .map(({ walletId: _w, ...movement }) => movement)
      .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''));
  }

  /** Every money movement, each tied to the one wallet it touches (a transfer gives two). */
  private entries(data: WalletLedgerData): (WalletMovement & { walletId: string })[] {
    const known = new Set(data.wallets.map(w => w.id));
    const resolve = (id: string | null | undefined) => resolveWalletId(id, known);
    const out: (WalletMovement & { walletId: string })[] = [];
    for (const e of data.expenses) {
      out.push({ walletId: resolve(e.walletId), id: e.id || '', date: e.date, createdAt: e.createdAt, kind: 'expense', amount: -(Number(e.totalCost) || 0), title: e.itemName || e.category });
    }
    for (const i of data.incomes) {
      out.push({ walletId: resolve(i.walletId), id: i.id || '', date: i.date, createdAt: i.createdAt, kind: 'income', amount: Number(i.amount) || 0, title: i.description || '' });
    }
    for (const t of data.transfers) {
      const from = t.fromWalletId ? resolve(t.fromWalletId) : null;
      const to = t.toWalletId ? resolve(t.toWalletId) : null;
      const base = { id: t.id, date: t.date, createdAt: t.createdAt, title: t.note || '' };
      if (t.kind === 'adjustment') {
        if (from) out.push({ ...base, walletId: from, kind: 'adjustment', amount: -t.amount });
        if (to) out.push({ ...base, walletId: to, kind: 'adjustment', amount: t.amount });
        continue;
      }
      if (from) out.push({ ...base, walletId: from, kind: 'transferOut', amount: -t.amount, otherWalletId: to });
      if (to) out.push({ ...base, walletId: to, kind: 'transferIn', amount: t.amount, otherWalletId: from });
    }
    // Lending takes money out of a wallet and repayment brings it back;
    // borrowing is the reverse. Neither is an expense or an income.
    for (const d of data.debts) {
      const sign = d.direction === 'lent' ? -1 : 1;
      out.push({
        walletId: resolve(d.walletId), id: d.id, date: d.date, createdAt: d.createdAt,
        kind: d.direction === 'lent' ? 'debtLent' : 'debtBorrowed', amount: sign * (Number(d.amount) || 0), title: d.personName,
      });
      for (const [paymentId, p] of Object.entries(d.payments || {})) {
        out.push({
          walletId: resolve(p.walletId), id: `${d.id}/${paymentId}`, date: p.date, createdAt: p.createdAt,
          kind: d.direction === 'lent' ? 'debtRepaidToMe' : 'debtRepaidByMe', amount: -sign * (Number(p.amount) || 0), title: d.personName,
        });
      }
    }
    return out;
  }

  // ── Last-used wallet (per device, per user) ─────────────────────────

  getLastWalletId(uid: string | null | undefined): string {
    if (!uid) return DEFAULT_WALLET_ID;
    try {
      return localStorage.getItem(`${LAST_WALLET_KEY}.${uid}`) || DEFAULT_WALLET_ID;
    } catch {
      return DEFAULT_WALLET_ID;
    }
  }

  rememberWallet(uid: string | null | undefined, walletId: string | null | undefined): void {
    if (!uid || !walletId) return;
    try {
      localStorage.setItem(`${LAST_WALLET_KEY}.${uid}`, walletId);
    } catch {
      // Private mode / storage full: the default just falls back to Cash.
    }
  }

  // ── Writes ─────────────────────────────────────────────────────────

  async saveWallet(data: Pick<Wallet, 'name' | 'type' | 'openingBalance'> & { order?: number }, walletId?: string): Promise<void> {
    const profile = await this.requirePersonalProfile();
    const now = new Date().toISOString();
    const fields = {
      name: data.name.trim(),
      type: data.type,
      openingBalance: Number(data.openingBalance) || 0,
      currency: profile.currency || null,
    };
    if (walletId) {
      const existing = (await firstValueFrom(this.wallets$)).find(w => w.id === walletId);
      // The built-in Cash wallet has no record until it is first edited.
      if (existing && !existing.isDefault) {
        await this.write(profile, 'wallets', 'update', walletId, { ...fields, updatedAt: now });
        return;
      }
      await this.write(profile, 'wallets', 'set', walletId, {
        ...fields,
        order: existing?.order ?? 0,
        archived: existing?.archived ?? false,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      });
      return;
    }
    const order = data.order ?? (await firstValueFrom(this.wallets$)).reduce((max, w) => Math.max(max, w.order), 0) + 1;
    await this.write(profile, 'wallets', 'set', this.personalOfflineData.createRecordId('wallets'), {
      ...fields,
      order,
      archived: false,
      createdAt: now,
    });
  }

  async setArchived(walletId: string, archived: boolean): Promise<void> {
    if (walletId === DEFAULT_WALLET_ID) return;
    const profile = await this.requirePersonalProfile();
    await this.write(profile, 'wallets', 'update', walletId, { archived, updatedAt: new Date().toISOString() });
  }

  /** Only for a wallet nothing points at; otherwise archive it. */
  async deleteWallet(walletId: string): Promise<void> {
    if (walletId === DEFAULT_WALLET_ID) return;
    const profile = await this.requirePersonalProfile();
    await this.write(profile, 'wallets', 'remove', walletId);
  }

  async addTransfer(data: Omit<WalletTransfer, 'id' | 'createdAt'>): Promise<void> {
    const profile = await this.requirePersonalProfile();
    const amount = Number(data.amount) || 0;
    if (amount <= 0) throw new Error('INVALID_AMOUNT');
    if (data.kind === 'transfer' && (!data.fromWalletId || !data.toWalletId || data.fromWalletId === data.toWalletId)) {
      throw new Error('INVALID_TRANSFER');
    }
    await this.write(profile, 'transfers', 'set', this.personalOfflineData.createRecordId('transfers'), {
      kind: data.kind,
      fromWalletId: data.fromWalletId || null,
      toWalletId: data.toWalletId || null,
      amount,
      date: data.date,
      note: (data.note || '').trim(),
      currency: profile.currency || null,
      createdAt: new Date().toISOString(),
    });
  }

  async deleteTransfer(transferId: string): Promise<void> {
    const profile = await this.requirePersonalProfile();
    await this.write(profile, 'transfers', 'remove', transferId);
  }

  // ── Internals ──────────────────────────────────────────────────────

  private withDefaultWallet(records: Wallet[]): Wallet[] {
    const wallets = records.map(w => ({
      ...w,
      openingBalance: Number(w.openingBalance) || 0,
      order: Number(w.order) || 0,
      isDefault: w.id === DEFAULT_WALLET_ID,
    }));
    if (!wallets.some(w => w.id === DEFAULT_WALLET_ID)) {
      // Name left empty: the UI shows the translated "Cash" until renamed.
      wallets.unshift({ id: DEFAULT_WALLET_ID, name: '', type: 'cash', openingBalance: 0, order: 0, isDefault: true });
    }
    return wallets.sort((a, b) => (a.isDefault ? -1 : b.isDefault ? 1 : a.order - b.order));
  }

  private readCollection<T extends { id: string }>(profile: UserProfile, collection: SpaceCollection): Observable<T[]> {
    const readCached = () => from(this.personalOfflineData.read<T>(profile, collection)).pipe(
      map(records => Object.entries(records).map(([id, record]) => ({ ...record, id }) as T)),
    );
    if (this.personalOfflineData.isOfflinePersonal(profile)) {
      // The local cache isn't live: every offline write goes through the
      // queue, so re-read on each queue change or the sheet that just saved
      // keeps showing the old list until the page is reopened.
      return this.offlineStore.queueChanged$.pipe(startWith(undefined), switchMap(readCached));
    }
    return from(this.spaceDataService.getActiveCollectionContext(profile, collection)).pipe(
      switchMap(({ canonicalRef, legacyRef }) => listVal<T>(canonicalRef || legacyRef, { keyField: 'id' })),
      map(records => {
        const list = records || [];
        const cached = Object.fromEntries(list.map(({ id, ...record }) => [id, record as Record<string, unknown>]));
        void this.personalOfflineData.cacheRemote(profile, collection, cached);
        return list;
      }),
      // A failed read would error every stream built on this one (the
      // wallets page would spin forever, the expense form's picker would
      // vanish), so fall back to the last cached copy.
      catchError(error => {
        console.error(`Error reading ${collection}:`, error);
        return readCached().pipe(catchError(() => of([] as T[])));
      }),
    );
  }

  private async write(
    profile: UserProfile,
    collection: 'wallets' | 'transfers',
    kind: 'set' | 'update' | 'remove',
    recordId: string,
    payload?: Record<string, unknown>,
  ): Promise<void> {
    if (this.personalOfflineData.isOfflinePersonal(profile)) {
      await this.personalOfflineData.write(profile, collection, kind, recordId, payload);
      return;
    }
    const { canonicalRef, legacyRef } = await this.spaceDataService.getActiveCollectionContext(profile, collection);
    const target = child(canonicalRef || legacyRef, recordId);
    if (kind === 'remove') await this.guardedWrite.remove(target);
    else if (kind === 'update') await this.guardedWrite.update(target, payload || {});
    else await this.guardedWrite.set(target, payload);
  }

  private async requirePersonalProfile(): Promise<UserProfile> {
    const profile = await firstValueFrom(this.authService.userProfile$);
    if (!profile?.uid) throw new Error('User not authenticated.');
    if (!isPersonalContext(profile)) throw new Error('WALLETS_PERSONAL_ONLY');
    return profile;
  }
}
