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
import { OfflineStoreService } from './offline-store.service';
import { localDateKey } from './debt.service';
import { filterByCurrency } from '../utils/currency-scope';

/** Money put towards a goal (positive) or taken back out (negative). */
export interface GoalEntry {
  amount: number;
  date: string;
  createdAt?: string;
}

export interface Goal {
  id: string;
  name: string;
  targetAmount: number;
  /** Optional "by" date, 'YYYY-MM-DD'. */
  deadline?: string | null;
  entries?: Record<string, GoalEntry>;
  /** Profile currency when the goal was saved; see utils/currency-scope. */
  currency?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface GoalView extends Goal {
  saved: number;
  remaining: number;
  /** 0–100. */
  pct: number;
  reached: boolean;
  /** Entries newest first, with their ids. */
  entryList: (GoalEntry & { id: string })[];
  /** About how much a month still reaches the deadline; null without one, once reached, or once it passed. */
  perMonth: number | null;
  deadlinePassed: boolean;
}

/** Whole months from today to the deadline, at least one (this month counts). */
export function monthsUntil(deadline: string, today = localDateKey()): number {
  const [ty, tm] = today.split('-').map(Number);
  const [dy, dm] = deadline.split('-').map(Number);
  return Math.max(1, (dy - ty) * 12 + (dm - tm) + 1);
}

/**
 * Savings goals, personal space only. What is saved is derived from the
 * entries every time, never stored. Entries are bookkeeping: the money stays
 * in the user's wallets (usually the same account), so wallet balances,
 * budgets and Cash Flow are unaffected.
 */
@Injectable({ providedIn: 'root' })
export class GoalService {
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

  readonly goals$: Observable<Goal[]> = combineLatest([this.personalProfile$, this.network.isOnline$]).pipe(
    switchMap(([profile]) => (profile
      ? this.readGoals(profile).pipe(map(goals => filterByCurrency(goals, profile.currency)))
      : of([] as Goal[]))),
    map(goals => goals.map(g => ({ ...g, targetAmount: Number(g.targetAmount) || 0 }))),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  /** Open goals first (nearest deadline, then newest), then reached ones. */
  readonly views$: Observable<GoalView[]> = this.goals$.pipe(
    map(goals => {
      const today = localDateKey();
      return goals.map(g => this.toView(g, today)).sort((a, b) => {
        if (a.reached !== b.reached) return a.reached ? 1 : -1;
        const ad = a.deadline || '9999-12-31';
        const bd = b.deadline || '9999-12-31';
        return ad.localeCompare(bd) || (b.createdAt || '').localeCompare(a.createdAt || '');
      });
    }),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  /**
   * Money set aside in goals (reached ones too, until it is taken out or the
   * goal is deleted). It stays in the wallets, so screens show
   * "free to spend = wallet total - this".
   */
  readonly setAside$: Observable<number> = this.views$.pipe(
    map(views => views.reduce((sum, v) => sum + v.saved, 0)),
    distinctUntilChanged(),
  );

  toView(goal: Goal, today = localDateKey()): GoalView {
    const entryList = Object.entries(goal.entries || {})
      .map(([id, e]) => ({ ...e, id, amount: Number(e.amount) || 0 }))
      .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''));
    const saved = Math.max(0, Math.round(entryList.reduce((sum, e) => sum + e.amount, 0) * 100) / 100);
    const remaining = Math.max(0, Math.round((goal.targetAmount - saved) * 100) / 100);
    const reached = goal.targetAmount > 0 && remaining <= 0;
    const deadlinePassed = !!goal.deadline && goal.deadline < today && !reached;
    const perMonth = goal.deadline && !reached && !deadlinePassed
      ? Math.ceil(remaining / monthsUntil(goal.deadline, today))
      : null;
    const pct = goal.targetAmount > 0 ? Math.min(100, Math.round((saved / goal.targetAmount) * 100)) : 0;
    return { ...goal, saved, remaining, pct, reached, entryList, perMonth, deadlinePassed };
  }

  // ── Writes ─────────────────────────────────────────────────────────

  async saveGoal(data: { name: string; targetAmount: number; deadline?: string | null }, goalId?: string): Promise<void> {
    const profile = await this.requirePersonalProfile();
    const now = new Date().toISOString();
    const fields = {
      name: data.name.trim(),
      targetAmount: Number(data.targetAmount) || 0,
      deadline: data.deadline || null,
    };
    if (!fields.name || fields.targetAmount <= 0) throw new Error('INVALID_GOAL');
    if (goalId) {
      await this.write(profile, 'update', goalId, { ...fields, updatedAt: now });
    } else {
      await this.write(profile, 'set', this.personalOfflineData.createRecordId('goals'), {
        ...fields, currency: profile.currency || null, createdAt: now,
      });
    }
  }

  async deleteGoal(goalId: string): Promise<void> {
    const profile = await this.requirePersonalProfile();
    await this.write(profile, 'remove', goalId);
  }

  /** Positive adds money, negative takes it out. */
  async addEntry(goalId: string, amount: number, date: string): Promise<void> {
    if (!amount) throw new Error('INVALID_AMOUNT');
    const goal = await this.requireGoal(goalId);
    const id = this.personalOfflineData.createRecordId('goals');
    await this.writeEntries(goalId, {
      ...(goal.entries || {}),
      [id]: { amount, date, createdAt: new Date().toISOString() },
    });
  }

  async deleteEntry(goalId: string, entryId: string): Promise<void> {
    const goal = await this.requireGoal(goalId);
    const { [entryId]: _removed, ...rest } = goal.entries || {};
    await this.writeEntries(goalId, rest);
  }

  // ── Internals ──────────────────────────────────────────────────────

  /**
   * The whole entries map is rewritten (not one child path), because the
   * offline cache merges updates one level deep. Fine for a personal record
   * that only one person edits. Same as debt payments.
   */
  private async writeEntries(goalId: string, entries: Record<string, GoalEntry>): Promise<void> {
    const profile = await this.requirePersonalProfile();
    await this.write(profile, 'update', goalId, {
      entries: Object.keys(entries).length ? entries : null,
      updatedAt: new Date().toISOString(),
    });
  }

  private async requireGoal(goalId: string): Promise<Goal> {
    const goal = (await firstValueFrom(this.goals$)).find(g => g.id === goalId);
    if (!goal) throw new Error('GOAL_NOT_FOUND');
    return goal;
  }

  private readGoals(profile: UserProfile): Observable<Goal[]> {
    const readCached = () => from(this.personalOfflineData.read<Goal>(profile, 'goals')).pipe(
      map(records => Object.entries(records).map(([id, record]) => ({ ...record, id }))),
    );
    if (this.personalOfflineData.isOfflinePersonal(profile)) {
      // The local cache isn't live: re-read after each queued offline write.
      return this.offlineStore.queueChanged$.pipe(startWith(undefined), switchMap(readCached));
    }
    return from(this.spaceDataService.getActiveCollectionContext(profile, 'goals')).pipe(
      switchMap(({ canonicalRef, legacyRef }) => listVal<Goal>(canonicalRef || legacyRef, { keyField: 'id' })),
      map(records => {
        const list = records || [];
        const cached = Object.fromEntries(list.map(({ id, ...record }) => [id, record as unknown as Record<string, unknown>]));
        void this.personalOfflineData.cacheRemote(profile, 'goals', cached);
        return list;
      }),
      catchError(error => {
        console.error('Error reading goals:', error);
        return readCached().pipe(catchError(() => of([] as Goal[])));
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
      await this.personalOfflineData.write(profile, 'goals', kind, recordId, payload);
      return;
    }
    const { canonicalRef, legacyRef } = await this.spaceDataService.getActiveCollectionContext(profile, 'goals');
    const target = child(canonicalRef || legacyRef, recordId);
    if (kind === 'remove') await this.guardedWrite.remove(target);
    else if (kind === 'update') await this.guardedWrite.update(target, payload || {});
    else await this.guardedWrite.set(target, payload);
  }

  private async requirePersonalProfile(): Promise<UserProfile> {
    const profile = await firstValueFrom(this.authService.userProfile$);
    if (!profile?.uid) throw new Error('User not authenticated.');
    if (!isPersonalContext(profile)) throw new Error('GOALS_PERSONAL_ONLY');
    return profile;
  }
}
