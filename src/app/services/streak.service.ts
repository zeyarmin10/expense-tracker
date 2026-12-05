import { Injectable, inject } from '@angular/core';
import { Database, child, listVal, ref } from '@angular/fire/database';
import { BehaviorSubject, Observable, combineLatest, firstValueFrom, from, fromEvent, of } from 'rxjs';
import { catchError, debounceTime, distinctUntilChanged, filter, map, shareReplay, startWith, switchMap } from 'rxjs/operators';
import { AuthService } from './auth';
import { isPersonalContext, UserProfile } from './user-data';
import { SpaceDataService } from './space-data.service';
import { PersonalOfflineDataService } from './personal-offline-data.service';
import { OfflineStoreService } from './offline-store.service';
import { WalletService } from './wallet.service';
import { GuardedWriteService } from './guarded-write.service';
import { NetworkService } from './network.service';
import { localDateKey } from './debt.service';
import { Streak, computeStreak } from '../utils/streak';

const SYNCED_KEY = 'kw.streakSync';

/** "Nothing spent today": keyed by its date, so marking a day twice is one record. */
export interface NoSpendDay {
  id: string;
  date: string;
  createdAt?: string;
}

/**
 * Days in a row with a record in the personal space (expense, income,
 * transfer, debt or repayment, or a day marked "nothing spent"), and its copy in notification_settings/{uid},
 * which the evening reminder reads: no reminder once today has a record, and
 * "Keep your 12-day streak" when one is at stake.
 */
@Injectable({ providedIn: 'root' })
export class StreakService {
  private authService = inject(AuthService);
  private walletService = inject(WalletService);
  private guardedWrite = inject(GuardedWriteService);
  private network = inject(NetworkService);
  private db = inject(Database);
  private spaceDataService = inject(SpaceDataService);
  private personalOfflineData = inject(PersonalOfflineDataService);
  private offlineStore = inject(OfflineStoreService);

  private readonly today$ = new BehaviorSubject<string>(localDateKey());
  private started = false;

  private readonly personalProfile$ = this.authService.userProfile$.pipe(
    map(profile => (profile?.uid && isPersonalContext(profile) ? profile : null)),
    distinctUntilChanged((a, b) => (a?.uid ?? null) === (b?.uid ?? null) && (a?.personalSpaceId ?? null) === (b?.personalSpaceId ?? null)),
  );

  private readonly personalUid$ = this.personalProfile$.pipe(
    map(profile => profile?.uid ?? null),
    distinctUntilChanged(),
  );

  /** Days marked "nothing spent". Empty outside a personal space. */
  readonly noSpendDays$: Observable<NoSpendDay[]> = combineLatest([this.personalProfile$, this.network.isOnline$]).pipe(
    switchMap(([profile]) => profile ? this.readNoSpend(profile) : of([])),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  /** null outside a personal space. */
  readonly streak$: Observable<Streak | null> = this.personalUid$.pipe(
    switchMap(uid => !uid ? of(null) : combineLatest([this.walletService.ledger$, this.noSpendDays$, this.today$]).pipe(
      map(([{ data }, noSpend, today]) => computeStreak([...this.recordDates(data), ...noSpend.map(d => d.date)], today)),
    )),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  /** Marks today (by default) as a day with nothing spent: it keeps the streak and stops the reminder. */
  async markNoSpend(date = localDateKey()): Promise<void> {
    const profile = await firstValueFrom(this.personalProfile$);
    if (!profile) throw new Error('NO_SPEND_PERSONAL_ONLY');
    await this.write(profile, 'set', date, { date, createdAt: new Date().toISOString() });
  }


  /** Call once at app start: keeps the day current and the reminder's copy in step. */
  init(): void {
    if (this.started || typeof document === 'undefined') return;
    this.started = true;
    // The app can stay open past midnight; a new day may end or keep the streak.
    fromEvent(document, 'visibilitychange').pipe(filter(() => document.visibilityState === 'visible'))
      .subscribe(() => {
        const today = localDateKey();
        if (today !== this.today$.value) this.today$.next(today);
      });
    combineLatest([this.personalUid$, this.streak$]).pipe(
      debounceTime(1500),
      filter(([uid, streak]) => !!uid && !!streak),
    ).subscribe(([uid, streak]) => void this.sync(uid!, streak!));
  }

  // The same read/write path as the other personal collections, so it works offline.
  private readNoSpend(profile: UserProfile): Observable<NoSpendDay[]> {
    const readCached = () => from(this.personalOfflineData.read<NoSpendDay>(profile, 'noSpend')).pipe(
      map(records => Object.entries(records).map(([id, record]) => ({ ...record, id, date: record.date || id }))),
    );
    if (this.personalOfflineData.isOfflinePersonal(profile)) {
      return this.offlineStore.queueChanged$.pipe(startWith(undefined), switchMap(readCached));
    }
    return from(this.spaceDataService.getActiveCollectionContext(profile, 'noSpend')).pipe(
      switchMap(({ canonicalRef, legacyRef }) => listVal<NoSpendDay>(canonicalRef || legacyRef, { keyField: 'id' })),
      map(records => (records || []).map(r => ({ ...r, date: r.date || r.id }))),
      // A failed read must not error streak$ for the rest of the session.
      catchError(error => {
        console.error('Error reading no-spend days:', error);
        return readCached().pipe(catchError(() => of([] as NoSpendDay[])));
      }),
    );
  }

  private async write(profile: UserProfile, kind: 'set', date: string, payload: Record<string, unknown>): Promise<void> {
    if (this.personalOfflineData.isOfflinePersonal(profile)) {
      await this.personalOfflineData.write(profile, 'noSpend', kind, date, payload);
      return;
    }
    const { canonicalRef, legacyRef } = await this.spaceDataService.getActiveCollectionContext(profile, 'noSpend');
    await this.guardedWrite.set(child(canonicalRef || legacyRef, date), payload);
  }

  private recordDates(data: { expenses: { date?: string; recurringId?: string }[]; incomes: { date?: string; recurringId?: string }[];
    transfers: { date?: string }[]; debts: { date?: string; payments?: Record<string, { date?: string }> }[] }): string[] {
    const dates: string[] = [];
    for (const list of [data.expenses, data.incomes, data.transfers] as { date?: string; recurringId?: string }[][]) {
      // Entries a repeating rule added by itself (salary, rent) aren't the
      // user's habit: counting them would keep the streak alive and silence
      // the evening reminder on days nothing was recorded by hand.
      for (const r of list) if (r.date && !r.recurringId) dates.push(r.date);
    }
    for (const d of data.debts) {
      if (d.date) dates.push(d.date);
      for (const p of Object.values(d.payments || {})) if (p.date) dates.push(p.date);
    }
    return dates;
  }

  /** Writes only when something changed: at most a few small writes a day. */
  private async sync(uid: string, streak: Streak): Promise<void> {
    const value = {
      lastEntryDate: streak.lastDate,
      streakDays: streak.days,
      streakEndDate: streak.endDate,
    };
    const key = `${SYNCED_KEY}.${uid}`;
    const serialized = JSON.stringify(value);
    try {
      if (localStorage.getItem(key) === serialized) return;
    } catch {
      // No storage: write every time, still harmless.
    }
    try {
      await this.guardedWrite.update(ref(this.db, `notification_settings/${uid}`), value);
      try { localStorage.setItem(key, serialized); } catch { /* ignore */ }
    } catch {
      // A missed sync only means a reminder that wasn't needed; try again next change.
    }
  }
}
