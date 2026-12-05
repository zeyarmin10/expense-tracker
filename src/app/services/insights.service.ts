import { Injectable, inject } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { BehaviorSubject, Observable, combineLatest, fromEvent, of } from 'rxjs';
import { catchError, distinctUntilChanged, filter, map, shareReplay, startWith, switchMap } from 'rxjs/operators';
import { AuthService } from './auth';
import { ExpenseService } from './expense';
import { IncomeService } from './income';
import { BudgetService } from './budget';
import {
  Insight, MonthlyRecap, RECAP_DAYS, computeInsights, computeRecap, monthKey,
} from '../utils/insights';
import { filterExactCurrency } from '../utils/currency-scope';

const RECAP_SEEN_KEY = 'kw.recapSeen';

/**
 * Dashboard insights ("Food: 23% more than this time last month") and the
 * monthly recap shown in the first days of a month. Everything is computed on
 * the device from the last two calendar months, in the profile's currency.
 */
@Injectable({ providedIn: 'root' })
export class InsightsService {
  private authService = inject(AuthService);
  private expenseService = inject(ExpenseService);
  private incomeService = inject(IncomeService);
  private budgetService = inject(BudgetService);
  private translate = inject(TranslateService);

  /** Bumped on dismiss so recap$ re-reads the device flag. */
  private readonly dismissed$ = new BehaviorSubject(0);

  private readonly scope$ = this.authService.userProfile$.pipe(
    map(p => (p?.uid ? { uid: p.uid, space: p.currentSpaceId || p.personalSpaceId || p.uid, currency: p.currency || 'MMK' } : null)),
    distinctUntilChanged((a, b) => a?.uid === b?.uid && a?.space === b?.space && a?.currency === b?.currency),
  );

  /**
   * The month, re-checked when the app comes back to the foreground: an app
   * left open over the 1st must load the new two-month window.
   */
  private readonly month$ = (typeof document === 'undefined'
    ? of(monthKey(new Date()))
    : fromEvent(document, 'visibilitychange').pipe(
      filter(() => document.visibilityState === 'visible'),
      map(() => monthKey(new Date())),
      startWith(monthKey(new Date())),
    )).pipe(distinctUntilChanged());

  private readonly data$ = combineLatest([this.scope$, this.month$]).pipe(
    switchMap(([scope]) => {
      if (!scope) return of(null);
      const now = new Date();
      const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const end = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);
      // The Dashboard's rule: the currency must match exactly.
      const inCurrency = <T extends { currency?: string }>(list: T[]) => filterExactCurrency(list, scope.currency);
      return combineLatest([
        this.expenseService.getExpenses(start, end).pipe(startWith([])),
        this.incomeService.getIncomes(start, end).pipe(startWith([])),
        this.budgetService.getBudgets(start, end).pipe(startWith([])),
      ]).pipe(
        map(([expenses, incomes, budgets]) => ({
          scope,
          expenses: inCurrency(expenses),
          incomes: inCurrency(incomes),
          budgets: inCurrency(budgets),
        })),
        catchError(() => of(null)),
      );
    }),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  readonly insights$: Observable<Insight[]> = this.data$.pipe(
    map(d => (d ? computeInsights(d.expenses, d.budgets, new Date(), this.translate.instant('UNCATEGORIZED')) : [])),
  );

  /** Last month's recap during the first days of this month, until dismissed. */
  readonly recap$: Observable<MonthlyRecap | null> = combineLatest([this.data$, this.dismissed$]).pipe(
    map(([d]) => {
      const now = new Date();
      if (!d || now.getDate() > RECAP_DAYS) return null;
      const recap = computeRecap(d.expenses, d.incomes, d.budgets, now, this.translate.instant('UNCATEGORIZED'));
      if (!recap || this.seenMonth(d.scope.space) === recap.month) return null;
      return recap;
    }),
  );

  /** Hide this month's recap on this device. */
  dismissRecap(month: string): void {
    const scope = this.currentSpace;
    if (!scope) return;
    try {
      localStorage.setItem(`${RECAP_SEEN_KEY}.${scope}`, month);
    } catch {
      // Private mode / full storage: it just shows again next time.
    }
    this.dismissed$.next(this.dismissed$.value + 1);
  }

  private currentSpace: string | null = null;

  constructor() {
    this.scope$.subscribe(s => (this.currentSpace = s?.space ?? null));
  }

  private seenMonth(space: string): string | null {
    try {
      return localStorage.getItem(`${RECAP_SEEN_KEY}.${space}`);
    } catch {
      return null;
    }
  }
}
