import { Injectable, inject } from '@angular/core';
import { child, listVal } from '@angular/fire/database';
import { Observable, combineLatest, firstValueFrom, from, of } from 'rxjs';
import { catchError, distinctUntilChanged, map, shareReplay, startWith, switchMap } from 'rxjs/operators';
import { AuthService } from './auth';
import { SpaceDataService } from './space-data.service';
import { isPersonalContext, UserProfile } from './user-data';
import { PersonalOfflineDataService } from './personal-offline-data.service';
import { NetworkService } from './network.service';
import { GuardedWriteService } from './guarded-write.service';
import { filterByCurrency } from '../utils/currency-scope';
import { OfflineStoreService } from './offline-store.service';

export type DebtDirection = 'lent' | 'borrowed';

export interface DebtPayment {
  amount: number;
  date: string;
  walletId?: string;
  note?: string;
  createdAt?: string;
}

export interface Debt {
  id: string;
  /** 'lent': someone owes me. 'borrowed': I owe someone. */
  direction: DebtDirection;
  personName: string;
  amount: number;
  date: string;
  dueDate?: string | null;
  note?: string;
  /** Wallet the money left (lent) or arrived in (borrowed). */
  walletId?: string;
  /** Profile currency when the debt was saved; see utils/currency-scope. */
  currency?: string | null;
  payments?: Record<string, DebtPayment>;
  createdAt?: string;
  updatedAt?: string;
}

export interface DebtView extends Debt {
  paid: number;
  remaining: number;
  settled: boolean;
  /** Payments newest first, with their ids. */
  paymentList: (DebtPayment & { id: string })[];
  /** Only for open debts with a due date. */
  dueState: 'overdue' | 'soon' | 'later' | null;
}

/** "Due soon" window for the dashboard card and the list badge. */
export const DEBT_DUE_SOON_DAYS = 3;

export function localDateKey(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Money lent and borrowed, personal space only. Like wallet balances,
 * what is still owed is derived from the payments every time, never stored.
 *
 * Debts move money between the user's wallets and other people, so they
 * count in wallet balances (WalletService) but are not expenses or incomes:
 * budgets and Cash Flow are unaffected.
 */
@Injectable({ providedIn: 'root' })
export class DebtService {
  private authService = inject(AuthService);
  private spaceDataService = inject(SpaceDataService);
  private personalOfflineData = inject(PersonalOfflineDataService);
  private network = inject(NetworkService);
  private guardedWrite = inject(GuardedWriteService);
  private offlineStore = inject(OfflineStoreService);

  private readonly personalProfile$ = this.authService.userProfile$.pipe(
    map(profile => (profile?.uid && isPersonalContext(profile) ? profile : null)),
    distinctUntilChanged((a, b) => (a?.uid ?? null) === (b?.uid ?? null)
      && (a?.personalSpaceId ?? null) === (b?.personalSpaceId ?? null)
      && (a?.currency ?? null) === (b?.currency ?? null)),
  );

  private readonly read$ = combineLatest([this.personalProfile$, this.network.isOnline$]).pipe(
    switchMap(([profile]) => (profile
      ? this.readDebts(profile).pipe(map(list => ({
        currency: profile.currency,
        debts: list.map(d => ({ ...d, amount: Number(d.amount) || 0 })),
      })))
      : of({ currency: null as string | null, debts: [] as Debt[] }))),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  /**
   * Every debt in every currency. Only for "is this wallet still used?":
   * amounts from here must never be added up.
   */
  readonly allDebts$: Observable<Debt[]> = this.read$.pipe(map(r => r.debts));

  /** Raw records in the profile's currency; [] outside a personal space. */
  readonly debts$: Observable<Debt[]> = this.read$.pipe(
    map(r => filterByCurrency(r.debts, r.currency)),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  /** With paid/remaining/due state; open debts first (soonest due first), then settled (newest first). */
  readonly views$: Observable<DebtView[]> = this.debts$.pipe(
    map(debts => {
      const today = localDateKey();
      return debts.map(d => this.toView(d, today)).sort((a, b) => {
        if (a.settled !== b.settled) return a.settled ? 1 : -1;
        if (!a.settled) {
          const ad = a.dueDate || '9999-12-31';
          const bd = b.dueDate || '9999-12-31';
          if (ad !== bd) return ad.localeCompare(bd);
        }
        return b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || '');
      });
    }),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  toView(debt: Debt, today = localDateKey()): DebtView {
    const paymentList = Object.entries(debt.payments || {})
      .map(([id, p]) => ({ ...p, id, amount: Number(p.amount) || 0 }))
      .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''));
    const paid = paymentList.reduce((sum, p) => sum + p.amount, 0);
    const remaining = Math.max(0, Math.round((debt.amount - paid) * 100) / 100);
    const settled = remaining <= 0;
    let dueState: DebtView['dueState'] = null;
    if (!settled && debt.dueDate) {
      const soon = new Date();
      soon.setDate(soon.getDate() + DEBT_DUE_SOON_DAYS);
      dueState = debt.dueDate < today ? 'overdue' : debt.dueDate <= localDateKey(soon) ? 'soon' : 'later';
    }
    return { ...debt, paid, remaining, settled, paymentList, dueState };
  }

  // ── Writes ─────────────────────────────────────────────────────────

  async saveDebt(
    data: Pick<Debt, 'direction' | 'personName' | 'amount' | 'date'> & { dueDate?: string | null; note?: string; walletId?: string },
    debtId?: string,
  ): Promise<void> {
    const profile = await this.requirePersonalProfile();
    const now = new Date().toISOString();
    const fields = {
      direction: data.direction,
      personName: data.personName.trim(),
      amount: Number(data.amount) || 0,
      date: data.date,
      dueDate: data.dueDate || null,
      note: (data.note || '').trim(),
      walletId: data.walletId || null,
    };
    if (fields.amount <= 0) throw new Error('INVALID_AMOUNT');
    if (debtId) {
      await this.write(profile, 'update', debtId, { ...fields, updatedAt: now });
    } else {
      await this.write(profile, 'set', this.personalOfflineData.createRecordId('debts'), {
        ...fields, currency: profile.currency || null, createdAt: now,
      });
    }
  }

  async deleteDebt(debtId: string): Promise<void> {
    const profile = await this.requirePersonalProfile();
    await this.write(profile, 'remove', debtId);
  }

  async addPayment(debtId: string, payment: DebtPayment): Promise<void> {
    const amount = Number(payment.amount) || 0;
    if (amount <= 0) throw new Error('INVALID_AMOUNT');
    const debt = await this.requireDebt(debtId);
    const id = this.personalOfflineData.createRecordId('debts');
    await this.writePayments(debtId, {
      ...(debt.payments || {}),
      [id]: {
        amount,
        date: payment.date,
        walletId: payment.walletId || null,
        note: (payment.note || '').trim(),
        createdAt: new Date().toISOString(),
      } as DebtPayment,
    });
  }

  async deletePayment(debtId: string, paymentId: string): Promise<void> {
    const debt = await this.requireDebt(debtId);
    const { [paymentId]: _removed, ...rest } = debt.payments || {};
    await this.writePayments(debtId, rest);
  }

  // ── Internals ──────────────────────────────────────────────────────

  /**
   * The whole payments map is rewritten (not one child path), because the
   * offline cache merges updates one level deep. Fine for a personal
   * record that only one person edits.
   */
  private async writePayments(debtId: string, payments: Record<string, DebtPayment>): Promise<void> {
    const profile = await this.requirePersonalProfile();
    await this.write(profile, 'update', debtId, {
      payments: Object.keys(payments).length ? payments : null,
      updatedAt: new Date().toISOString(),
    });
  }

  private async requireDebt(debtId: string): Promise<Debt> {
    const debt = (await firstValueFrom(this.debts$)).find(d => d.id === debtId);
    if (!debt) throw new Error('DEBT_NOT_FOUND');
    return debt;
  }

  private readDebts(profile: UserProfile): Observable<Debt[]> {
    const readCached = () => from(this.personalOfflineData.read<Debt>(profile, 'debts')).pipe(
      map(records => Object.entries(records).map(([id, record]) => ({ ...record, id }))),
    );
    if (this.personalOfflineData.isOfflinePersonal(profile)) {
      // The local cache isn't live: re-read after each queued offline write
      // so a saved debt or repayment shows up without reopening the page.
      return this.offlineStore.queueChanged$.pipe(startWith(undefined), switchMap(readCached));
    }
    return from(this.spaceDataService.getActiveCollectionContext(profile, 'debts')).pipe(
      switchMap(({ canonicalRef, legacyRef }) => listVal<Debt>(canonicalRef || legacyRef, { keyField: 'id' })),
      map(records => {
        const list = records || [];
        const cached = Object.fromEntries(list.map(({ id, ...record }) => [id, record as unknown as Record<string, unknown>]));
        void this.personalOfflineData.cacheRemote(profile, 'debts', cached);
        return list;
      }),
      // A failed read would error the debts page and every wallet balance
      // built on it, so fall back to the last cached copy.
      catchError(error => {
        console.error('Error reading debts:', error);
        return readCached().pipe(catchError(() => of([] as Debt[])));
      }),
    );
  }

  private async write(
    profile: UserProfile,
    kind: 'set' | 'update' | 'remove',
    recordId: string,
    payload?: Record<string, unknown>,
  ): Promise<void> {
    if (this.personalOfflineData.isOfflinePersonal(profile)) {
      await this.personalOfflineData.write(profile, 'debts', kind, recordId, payload);
      return;
    }
    const { canonicalRef, legacyRef } = await this.spaceDataService.getActiveCollectionContext(profile, 'debts');
    const target = child(canonicalRef || legacyRef, recordId);
    if (kind === 'remove') await this.guardedWrite.remove(target);
    else if (kind === 'update') await this.guardedWrite.update(target, payload || {});
    else await this.guardedWrite.set(target, payload);
  }

  private async requirePersonalProfile(): Promise<UserProfile> {
    const profile = await firstValueFrom(this.authService.userProfile$);
    if (!profile?.uid) throw new Error('User not authenticated.');
    if (!isPersonalContext(profile)) throw new Error('DEBTS_PERSONAL_ONLY');
    return profile;
  }
}
