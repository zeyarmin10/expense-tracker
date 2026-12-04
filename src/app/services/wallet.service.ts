import { Injectable, inject } from '@angular/core';
import { child, listVal } from '@angular/fire/database';
import { Observable, combineLatest, firstValueFrom, from, of } from 'rxjs';
import { distinctUntilChanged, map, shareReplay, switchMap } from 'rxjs/operators';
import { AuthService } from './auth';
import { SpaceCollection, SpaceDataService } from './space-data.service';
import { isPersonalContext, UserProfile } from './user-data';
import { PersonalOfflineDataService } from './personal-offline-data.service';
import { NetworkService } from './network.service';
import { GuardedWriteService } from './guarded-write.service';
import { ExpenseService, ServiceIExpense } from './expense';
import { IncomeService, ServiceIIncome } from './income';

export type WalletType = 'cash' | 'mobile' | 'bank' | 'other';

export interface Wallet {
  id: string;
  name: string;
  type: WalletType;
  openingBalance: number;
  order: number;
  archived?: boolean;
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
  createdAt?: string;
}

export interface WalletBalance {
  wallet: Wallet;
  balance: number;
  /** Expenses, incomes and transfers that touch this wallet. */
  movementCount: number;
}

export interface WalletMovement {
  id: string;
  date: string;
  createdAt?: string;
  kind: 'expense' | 'income' | 'transferIn' | 'transferOut' | 'adjustment';
  /** Signed: positive adds to the wallet, negative takes from it. */
  amount: number;
  title: string;
  /** For a transfer: the wallet on the other side. */
  otherWalletId?: string | null;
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
 * Wallets (cash, KBZPay, bank…) for the personal space. Balances are derived
 * from the records every time — opening balance + incomes − expenses ±
 * transfers — never stored, so they can't drift from the history.
 */
@Injectable({ providedIn: 'root' })
export class WalletService {
  private authService = inject(AuthService);
  private spaceDataService = inject(SpaceDataService);
  private personalOfflineData = inject(PersonalOfflineDataService);
  private network = inject(NetworkService);
  private guardedWrite = inject(GuardedWriteService);
  private expenseService = inject(ExpenseService);
  private incomeService = inject(IncomeService);

  private readonly personalProfile$ = this.authService.userProfile$.pipe(
    map(profile => (profile?.uid && isPersonalContext(profile) ? profile : null)),
    distinctUntilChanged((a, b) => (a?.uid ?? null) === (b?.uid ?? null) && (a?.personalSpaceId ?? null) === (b?.personalSpaceId ?? null)),
  );

  /** Every wallet, archived ones included, sorted. Always contains the Cash wallet. Empty outside a personal space. */
  readonly wallets$: Observable<Wallet[]> = combineLatest([this.personalProfile$, this.network.isOnline$]).pipe(
    switchMap(([profile]) => profile ? this.readCollection<Wallet>(profile, 'wallets') : of(null)),
    map(records => records === null ? [] : this.withDefaultWallet(records)),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  readonly activeWallets$: Observable<Wallet[]> = this.wallets$.pipe(
    map(wallets => wallets.filter(w => !w.archived)),
  );

  readonly transfers$: Observable<WalletTransfer[]> = combineLatest([this.personalProfile$, this.network.isOnline$]).pipe(
    switchMap(([profile]) => profile ? this.readCollection<WalletTransfer>(profile, 'transfers') : of([])),
    map(records => (records || [])
      .map(t => ({ ...t, amount: Number(t.amount) || 0 }))
      .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''))),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  /** Balance of every wallet (archived ones too) plus the movements behind them. */
  readonly ledger$: Observable<{ balances: WalletBalance[]; expenses: ServiceIExpense[]; incomes: ServiceIIncome[]; transfers: WalletTransfer[] }> =
    this.personalProfile$.pipe(
      switchMap(profile => {
        if (!profile) return of({ balances: [], expenses: [], incomes: [], transfers: [] });
        return combineLatest([
          this.wallets$,
          this.expenseService.getExpenses(),
          this.incomeService.getIncomes(),
          this.transfers$,
        ]).pipe(
          map(([wallets, expenses, incomes, transfers]) => ({
            balances: this.computeBalances(wallets, expenses, incomes, transfers),
            expenses,
            incomes,
            transfers,
          })),
        );
      }),
      shareReplay({ bufferSize: 1, refCount: true }),
    );

  readonly balances$: Observable<WalletBalance[]> = this.ledger$.pipe(map(l => l.balances));

  computeBalances(
    wallets: Wallet[],
    expenses: ServiceIExpense[],
    incomes: ServiceIIncome[],
    transfers: WalletTransfer[],
  ): WalletBalance[] {
    const known = new Set(wallets.map(w => w.id));
    // A record pointing at a deleted wallet counts toward Cash, like one
    // with no wallet at all, so money never silently disappears.
    const resolve = (id: string | null | undefined) => (id && known.has(id) ? id : DEFAULT_WALLET_ID);
    const totals = new Map<string, { balance: number; count: number }>(
      wallets.map(w => [w.id, { balance: Number(w.openingBalance) || 0, count: 0 }]),
    );
    const add = (id: string, amount: number) => {
      const entry = totals.get(id);
      if (!entry) return;
      entry.balance += amount;
      entry.count += 1;
    };
    for (const e of expenses) add(resolve(e.walletId), -(Number(e.totalCost) || 0));
    for (const i of incomes) add(resolve(i.walletId), Number(i.amount) || 0);
    for (const t of transfers) {
      if (t.fromWalletId) add(resolve(t.fromWalletId), -t.amount);
      if (t.toWalletId) add(resolve(t.toWalletId), t.amount);
    }
    return wallets.map(wallet => ({
      wallet,
      balance: totals.get(wallet.id)?.balance ?? 0,
      movementCount: totals.get(wallet.id)?.count ?? 0,
    }));
  }

  /** Newest first. */
  movementsFor(
    walletId: string,
    wallets: Wallet[],
    expenses: ServiceIExpense[],
    incomes: ServiceIIncome[],
    transfers: WalletTransfer[],
  ): WalletMovement[] {
    const known = new Set(wallets.map(w => w.id));
    const resolve = (id: string | null | undefined) => (id && known.has(id) ? id : DEFAULT_WALLET_ID);
    const out: WalletMovement[] = [];
    for (const e of expenses) {
      if (resolve(e.walletId) !== walletId) continue;
      out.push({ id: e.id || '', date: e.date, createdAt: e.createdAt, kind: 'expense', amount: -(Number(e.totalCost) || 0), title: e.itemName || e.category });
    }
    for (const i of incomes) {
      if (resolve(i.walletId) !== walletId) continue;
      out.push({ id: i.id || '', date: i.date, createdAt: i.createdAt, kind: 'income', amount: Number(i.amount) || 0, title: i.description || '' });
    }
    for (const t of transfers) {
      const from = t.fromWalletId ? resolve(t.fromWalletId) : null;
      const to = t.toWalletId ? resolve(t.toWalletId) : null;
      if (t.kind === 'adjustment') {
        if (from === walletId) out.push({ id: t.id, date: t.date, createdAt: t.createdAt, kind: 'adjustment', amount: -t.amount, title: t.note || '' });
        if (to === walletId) out.push({ id: t.id, date: t.date, createdAt: t.createdAt, kind: 'adjustment', amount: t.amount, title: t.note || '' });
        continue;
      }
      if (from === walletId) out.push({ id: t.id, date: t.date, createdAt: t.createdAt, kind: 'transferOut', amount: -t.amount, title: t.note || '', otherWalletId: to });
      if (to === walletId) out.push({ id: t.id, date: t.date, createdAt: t.createdAt, kind: 'transferIn', amount: t.amount, title: t.note || '', otherWalletId: from });
    }
    return out.sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''));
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
    if (this.personalOfflineData.isOfflinePersonal(profile)) {
      return from(this.personalOfflineData.read<T>(profile, collection)).pipe(
        map(records => Object.entries(records).map(([id, record]) => ({ ...record, id }) as T)),
      );
    }
    return from(this.spaceDataService.getActiveCollectionContext(profile, collection)).pipe(
      switchMap(({ canonicalRef, legacyRef }) => listVal<T>(canonicalRef || legacyRef, { keyField: 'id' })),
      map(records => {
        const list = records || [];
        const cached = Object.fromEntries(list.map(({ id, ...record }) => [id, record as Record<string, unknown>]));
        void this.personalOfflineData.cacheRemote(profile, collection, cached);
        return list;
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
