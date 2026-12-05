import { Injectable, inject } from '@angular/core';
import { child, listVal } from '@angular/fire/database';
import { BehaviorSubject, Observable, combineLatest, firstValueFrom, from, fromEvent, of } from 'rxjs';
import {
  catchError, debounceTime, distinctUntilChanged, filter, map, shareReplay, startWith, switchMap,
} from 'rxjs/operators';
import { AuthService } from './auth';
import { SpaceDataService } from './space-data.service';
import { isPersonalContext, UserProfile } from './user-data';
import { PersonalOfflineDataService } from './personal-offline-data.service';
import { NetworkService } from './network.service';
import { GuardedWriteService } from './guarded-write.service';
import { OfflineStoreService } from './offline-store.service';
import { ExpenseService } from './expense';
import { IncomeService } from './income';
import { localDateKey } from './debt.service';

export type RecurringKind = 'expense' | 'income';
export type RecurringFrequency = 'weekly' | 'monthly' | 'yearly';
/** 'auto': the entry is added by itself. 'confirm': it waits on the dashboard for Add / Skip. */
export type RecurringMode = 'auto' | 'confirm';

export interface RecurringRule {
  id: string;
  kind: RecurringKind;
  /** Expense item name, or income description. */
  title: string;
  /** Expense only. */
  category?: string;
  quantity?: number;
  unit?: string;
  /** Total per occurrence. */
  amount: number;
  walletId?: string;
  frequency: RecurringFrequency;
  /** First occurrence; fixes the weekday / day of month / date of year. */
  startDate: string;
  /** Next occurrence not yet added or skipped. */
  nextDate: string;
  mode: RecurringMode;
  active: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export type RecurringRuleInput = Omit<RecurringRule, 'id' | 'nextDate' | 'active' | 'createdAt' | 'updatedAt'>;

/** Upcoming window for the dashboard card. */
export const RECURRING_UPCOMING_DAYS = 7;
/** Catch-up cap per rule and run: a long-unopened app must not flood the list. */
const MAX_CATCH_UP = 24;

// ── Date maths on local yyyy-MM-dd keys ─────────────────────────────

function parseKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12);
}

function addDays(key: string, days: number): string {
  const d = parseKey(key);
  d.setDate(d.getDate() + days);
  return localDateKey(d);
}

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(year, monthIndex + 1, 0).getDate();
}

/** The occurrence in a given month: the anchor day, or the month's last day if shorter (31st → 28 Feb). */
function monthlyOccurrence(year: number, monthIndex: number, anchorDay: number): string {
  return localDateKey(new Date(year, monthIndex, Math.min(anchorDay, daysInMonth(year, monthIndex)), 12));
}

/** First occurrence strictly after `after`, never before the rule's start date. */
export function occurrenceAfter(rule: Pick<RecurringRule, 'frequency' | 'startDate'>, after: string): string {
  const start = rule.startDate;
  if (after < start) return start;
  const startDate = parseKey(start);
  if (rule.frequency === 'weekly') {
    const days = Math.round((parseKey(after).getTime() - startDate.getTime()) / 86_400_000);
    return addDays(start, (Math.floor(days / 7) + 1) * 7);
  }
  const anchorDay = startDate.getDate();
  const ref = parseKey(after);
  if (rule.frequency === 'monthly') {
    for (let i = 0; i < 3; i++) {
      const candidate = monthlyOccurrence(ref.getFullYear(), ref.getMonth() + i, anchorDay);
      if (candidate > after) return candidate;
    }
  } else {
    const month = startDate.getMonth();
    for (let i = 0; i < 3; i++) {
      const candidate = monthlyOccurrence(ref.getFullYear() + i, month, anchorDay);
      if (candidate > after) return candidate;
    }
  }
  return addDays(after, 1);
}

/** Deterministic record id: the same occurrence is the same record on every device. */
export function recurringRecordId(ruleId: string, date: string): string {
  return `rec_${ruleId}_${date.replace(/-/g, '')}`;
}

/**
 * Repeating expenses and income (rent, phone bill, salary), personal space
 * only. Rules are stored; the entries they produce are ordinary expense /
 * income records with a fixed id per occurrence, written with setIfMissing,
 * so two devices or an offline queue can never add the same one twice, and
 * an entry the user edited or deleted is never overwritten.
 *
 * Runs on the client: when the app opens or comes back to the foreground,
 * every 'auto' rule whose next date has come is added and moved forward.
 * 'confirm' rules wait on the dashboard for Add / Skip.
 */
@Injectable({ providedIn: 'root' })
export class RecurringService {
  private authService = inject(AuthService);
  private spaceDataService = inject(SpaceDataService);
  private personalOfflineData = inject(PersonalOfflineDataService);
  private network = inject(NetworkService);
  private guardedWrite = inject(GuardedWriteService);
  private offlineStore = inject(OfflineStoreService);
  private expenseService = inject(ExpenseService);
  private incomeService = inject(IncomeService);

  private readonly personalProfile$ = this.authService.userProfile$.pipe(
    map(profile => (profile?.uid && isPersonalContext(profile) ? profile : null)),
    distinctUntilChanged((a, b) => (a?.uid ?? null) === (b?.uid ?? null) && (a?.personalSpaceId ?? null) === (b?.personalSpaceId ?? null)),
  );

  /** Today's key; refreshed when the app returns to the foreground (it may have been open past midnight). */
  private readonly today$ = new BehaviorSubject<string>(localDateKey());
  readonly todayKey$ = this.today$.asObservable();

  /** Every rule, sorted by next date. [] outside a personal space. */
  readonly rules$: Observable<RecurringRule[]> = combineLatest([this.personalProfile$, this.network.isOnline$]).pipe(
    switchMap(([profile]) => (profile ? this.readRules(profile) : of([] as RecurringRule[]))),
    map(rules => rules
      .map(r => ({ ...r, amount: Number(r.amount) || 0, active: r.active !== false }))
      .sort((a, b) => a.nextDate.localeCompare(b.nextDate) || a.title.localeCompare(b.title))),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  /** 'confirm' rules whose date has come, waiting for Add / Skip. */
  readonly dueToConfirm$: Observable<RecurringRule[]> = combineLatest([this.rules$, this.today$]).pipe(
    map(([rules, today]) => rules.filter(r => r.active && r.mode === 'confirm' && r.nextDate <= today)),
  );

  /** Active rules coming up in the next few days (after today). */
  readonly upcoming$: Observable<RecurringRule[]> = combineLatest([this.rules$, this.today$]).pipe(
    map(([rules, today]) => {
      const until = addDays(today, RECURRING_UPCOMING_DAYS);
      return rules.filter(r => r.active && r.nextDate > today && r.nextDate <= until);
    }),
  );

  private started = false;
  private running = false;

  /** Call once at app start. */
  init(): void {
    if (this.started || typeof document === 'undefined') return;
    this.started = true;
    fromEvent(document, 'visibilitychange').pipe(filter(() => document.visibilityState === 'visible'))
      .subscribe(() => {
        const today = localDateKey();
        if (today !== this.today$.value) this.today$.next(today);
      });
    combineLatest([this.personalProfile$, this.rules$, this.today$]).pipe(
      debounceTime(800),
      filter(([profile]) => !!profile),
    ).subscribe(([, rules, today]) => void this.addDueAuto(rules, today));
  }

  // ── Rules ─────────────────────────────────────────────────────────

  /**
   * New rule from a just-saved entry: that entry is the first occurrence, so
   * the rule starts counting after it.
   */
  async createRule(input: RecurringRuleInput): Promise<void> {
    const profile = await this.requirePersonalProfile();
    const now = new Date().toISOString();
    await this.write(profile, 'set', this.personalOfflineData.createRecordId('recurring'), this.clean({
      ...input,
      title: (input.title || '').trim(),
      amount: Number(input.amount) || 0,
      nextDate: occurrenceAfter(input, input.startDate),
      active: true,
      createdAt: now,
      updatedAt: now,
    }));
  }

  async updateRule(rule: RecurringRule, changes: Partial<Pick<RecurringRule, 'title' | 'amount' | 'walletId' | 'frequency' | 'mode' | 'nextDate'>>): Promise<void> {
    const profile = await this.requirePersonalProfile();
    const patch: Record<string, unknown> = { ...changes, updatedAt: new Date().toISOString() };
    if (changes.amount !== undefined && changes.amount !== rule.amount) {
      // A new total replaces the "2 × 1,500" split the first entry had.
      patch['quantity'] = 1;
      patch['amount'] = Number(changes.amount) || 0;
    }
    if ((changes.frequency && changes.frequency !== rule.frequency) || (changes.nextDate && changes.nextDate !== rule.nextDate)) {
      // The pattern is anchored on the start date (weekday / day of month):
      // a new frequency or next date restarts it from that next date.
      patch['startDate'] = changes.nextDate || rule.nextDate;
    }
    if (typeof patch['title'] === 'string') patch['title'] = (patch['title'] as string).trim();
    await this.write(profile, 'update', rule.id, this.clean(patch));
  }

  async setActive(rule: RecurringRule, active: boolean): Promise<void> {
    const profile = await this.requirePersonalProfile();
    const patch: Record<string, unknown> = { active, updatedAt: new Date().toISOString() };
    if (active) {
      // Resuming doesn't back-fill the paused months: carry on from today.
      const today = localDateKey();
      if (rule.nextDate < today) patch['nextDate'] = occurrenceAfter(rule, addDays(today, -1));
    }
    await this.write(profile, 'update', rule.id, patch);
  }

  async deleteRule(ruleId: string): Promise<void> {
    const profile = await this.requirePersonalProfile();
    await this.write(profile, 'remove', ruleId);
  }

  // ── Occurrences ───────────────────────────────────────────────────

  /** Adds the waiting occurrence (optionally with this month's real amount) and moves on. */
  async confirm(rule: RecurringRule, amount = rule.amount): Promise<void> {
    const profile = await this.requirePersonalProfile();
    await this.addEntry(profile, rule, rule.nextDate, amount);
    await this.write(profile, 'update', rule.id, { nextDate: occurrenceAfter(rule, rule.nextDate), updatedAt: new Date().toISOString() });
  }

  async skip(rule: RecurringRule): Promise<void> {
    const profile = await this.requirePersonalProfile();
    await this.write(profile, 'update', rule.id, { nextDate: occurrenceAfter(rule, rule.nextDate), updatedAt: new Date().toISOString() });
  }

  private async addDueAuto(rules: RecurringRule[], today: string): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const profile = await this.requirePersonalProfile();
      for (const rule of rules) {
        if (!rule.active || rule.mode !== 'auto' || rule.nextDate > today) continue;
        let date = rule.nextDate;
        for (let n = 0; date <= today && n < MAX_CATCH_UP; n++) {
          await this.addEntry(profile, rule, date, rule.amount);
          date = occurrenceAfter(rule, date);
        }
        // Past the cap, jump to the next date from today instead of looping on.
        if (date <= today) date = occurrenceAfter(rule, today);
        await this.write(profile, 'update', rule.id, { nextDate: date, updatedAt: new Date().toISOString() });
      }
    } catch (error) {
      console.error('Recurring entries:', error);
    } finally {
      this.running = false;
    }
  }

  private async addEntry(profile: UserProfile, rule: RecurringRule, date: string, amount: number): Promise<void> {
    const recordId = recurringRecordId(rule.id, date);
    if (rule.kind === 'expense') {
      const sameAmount = amount === rule.amount;
      const quantity = sameAmount && rule.quantity && rule.quantity > 0 ? rule.quantity : 1;
      await this.expenseService.addExpense({
        date,
        category: rule.category || '',
        itemName: rule.title || rule.category || '-',
        quantity,
        unit: rule.unit || '',
        price: amount / quantity,
        ...(rule.walletId ? { walletId: rule.walletId } : {}),
        recurringId: rule.id,
      }, { recordId });
      return;
    }
    await this.incomeService.addIncome({
      description: rule.title || '',
      amount,
      date,
      ...(rule.walletId ? { walletId: rule.walletId } : {}),
      recurringId: rule.id,
      currency: profile.currency || 'MMK',
    }, { recordId });
  }

  // ── Internals ─────────────────────────────────────────────────────

  private clean(record: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(record).filter(([, v]) => v !== undefined));
  }

  private readRules(profile: UserProfile): Observable<RecurringRule[]> {
    const readCached = () => from(this.personalOfflineData.read<RecurringRule>(profile, 'recurring')).pipe(
      map(records => Object.entries(records).map(([id, record]) => ({ ...record, id }))),
    );
    if (this.personalOfflineData.isOfflinePersonal(profile)) {
      // The local cache isn't live: re-read after each queued offline write.
      return this.offlineStore.queueChanged$.pipe(startWith(undefined), switchMap(readCached));
    }
    return from(this.spaceDataService.getActiveCollectionContext(profile, 'recurring')).pipe(
      switchMap(({ canonicalRef, legacyRef }) => listVal<RecurringRule>(canonicalRef || legacyRef, { keyField: 'id' })),
      map(records => {
        const list = records || [];
        const cached = Object.fromEntries(list.map(({ id, ...record }) => [id, record as unknown as Record<string, unknown>]));
        void this.personalOfflineData.cacheRemote(profile, 'recurring', cached);
        return list;
      }),
      catchError(error => {
        console.error('Error reading recurring rules:', error);
        return readCached().pipe(catchError(() => of([] as RecurringRule[])));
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
      await this.personalOfflineData.write(profile, 'recurring', kind, recordId, payload);
      return;
    }
    const { canonicalRef, legacyRef } = await this.spaceDataService.getActiveCollectionContext(profile, 'recurring');
    const target = child(canonicalRef || legacyRef, recordId);
    if (kind === 'remove') await this.guardedWrite.remove(target);
    else if (kind === 'update') await this.guardedWrite.update(target, payload || {});
    else await this.guardedWrite.set(target, payload);
  }

  private async requirePersonalProfile(): Promise<UserProfile> {
    const profile = await firstValueFrom(this.authService.userProfile$);
    if (!profile?.uid) throw new Error('User not authenticated.');
    if (!isPersonalContext(profile)) throw new Error('RECURRING_PERSONAL_ONLY');
    return profile;
  }
}
