import {
  Component,
  OnInit,
  OnDestroy,
  inject,
  ViewChild,
  ElementRef,
  ChangeDetectorRef,
  ChangeDetectionStrategy,
} from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  Observable,
  BehaviorSubject,
  Subscription,
  combineLatest,
  map,
  shareReplay,
  take,
  startWith,
} from 'rxjs';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { AuthService } from '../../services/auth';
import { ExpenseService } from '../../services/expense';
import { IncomeService } from '../../services/income';
import { DateFilterService, DateRange, formatDateFilterLabel, getCustomBudgetPeriodRange, getDefaultCustomDateRange } from '../../services/date-filter.service';
import { FormatService } from '../../services/format.service';
import { DailyCashFlowData, ProfitLossService } from '../../services/profit-loss.service';
import { UserProfile } from '../../services/user-data';
import { Chart, registerables } from 'chart.js';
import { LucideAngularModule, TrendingUp, TrendingDown, Wallet, CalendarDays, ArrowDown, ArrowUp, ChartColumn, ChevronDown, ChevronUp } from 'lucide-angular';
import { DateRangeInputComponent } from '../common/date-range-input/date-range-input.component';
import { WalletFilterComponent, filterByWallet } from '../common/wallet-filter/wallet-filter.component';
import { Wallet as WalletRecord, WalletService } from '../../services/wallet.service';
import { BURMESE_DAY_NAMES, BURMESE_MONTH_ABBREVIATIONS } from '../../core/constants/app.constants';

Chart.register(...registerables);

/** Everything the redesigned page renders, derived once per data change. */
interface CashFlowView {
  currency: string;
  cashIn: number;
  cashOut: number;
  net: number;
  /** Cash out as % of cash in; null when nothing came in. */
  ratio: number | null;
  /** Newest first. */
  days: DailyCashFlowData[];
  avgNet: number;
  best: DailyCashFlowData | null;
  worst: DailyCashFlowData | null;
}

@Component({
  selector: 'app-cash-flow',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    TranslateModule,
    LucideAngularModule,
    DateRangeInputComponent,
    WalletFilterComponent,
  ],
  providers: [DatePipe],
  templateUrl: './cash-flow.html',
  styleUrls: ['./cash-flow.css', '../expense/expense.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CashFlow implements OnInit, OnDestroy {
  private dateFilterService = inject(DateFilterService);
  public datePipe = inject(DatePipe);
  private expenseService = inject(ExpenseService);
  private incomeService = inject(IncomeService);
  private translate = inject(TranslateService);
  private authService = inject(AuthService);
  private cdr = inject(ChangeDetectorRef);
  public formatService = inject(FormatService);
  private profitLossService = inject(ProfitLossService);
  private walletService = inject(WalletService);

  private cashFlowChartCanvas?: ElementRef<HTMLCanvasElement>;
  private latestCashFlows: DailyCashFlowData[] = [];

  // The canvas only exists while there is data (it sits inside *ngIf), so
  // (re)draw whenever it appears and drop the chart when it goes away.
  @ViewChild('cashFlowChartCanvas')
  set chartCanvas(ref: ElementRef<HTMLCanvasElement> | undefined) {
    if (ref === this.cashFlowChartCanvas) return;
    this.cashFlowChartCanvas = ref;
    if (ref) {
      setTimeout(() => this.renderChart(this.latestCashFlows), 0);
    } else {
      this.chartInstance?.destroy();
      this.chartInstance = undefined;
    }
  }

  userProfile: UserProfile | null = null;
  private activeSpaceModeKey: string | null = null;

  private subscriptions: Subscription = new Subscription();
  private chartInstance: Chart | undefined;
  private themeObserver: MutationObserver | undefined;

  dailyCashFlow$!: Observable<DailyCashFlowData[]>;
  view$!: Observable<CashFlowView>;

  private _selectedDateRange$ = new BehaviorSubject<string>('currentMonth');
  private _startDate$ = new BehaviorSubject<string>('');
  private _endDate$ = new BehaviorSubject<string>('');
  /** '' = all wallets. Personal space only; the chips hide in a group. */
  readonly walletFilter$ = new BehaviorSubject<string>('');

  selectedDateFilter: string = 'currentMonth';
  dateFilterMode: 'today' | 'week' | 'month' | 'custom' = 'month';
  showCustomDatePicker = false;
  startDate: string = '';
  endDate: string = '';
  @ViewChild('filterDateRangeInput') private filterDateRangeInput?: DateRangeInputComponent;
  isChoosingDateRange = false;
  private dateRangePicked = false;
  private applyDefaultRangeOnDismiss = false;

  readonly iconTrendingUp = TrendingUp;
  readonly iconTrendingDown = TrendingDown;
  readonly iconWallet = Wallet;
  readonly iconCalendar = CalendarDays;
  readonly iconArrowDown = ArrowDown;
  readonly iconArrowUp = ArrowUp;
  readonly iconChart = ChartColumn;
  readonly iconChevronDown = ChevronDown;
  readonly iconChevronUp = ChevronUp;

  /** Day-by-day list starts short; "show more" reveals the rest. */
  readonly initialDayCount = 7;
  visibleDayCount = this.initialDayCount;

  constructor() {
    const initialRange = this.dateFilterService.getDateRange(this.datePipe, this.selectedDateFilter);
    this.startDate = initialRange.start;
    this.endDate = initialRange.end;
    this._startDate$.next(this.startDate);
    this._endDate$.next(this.endDate);

    const dateRange$ = combineLatest([
      this._selectedDateRange$,
      this._startDate$,
      this._endDate$,
    ]).pipe(
      map(([dateRange, startDate, endDate]) =>
        this.dateFilterService.getDateRange(this.datePipe, dateRange, startDate, endDate)
      )
    );

    const profileCurrency$ = this.authService.userProfile$.pipe(
      map(profile => profile?.currency ?? null)
    );

    // Per wallet, Cash Flow still counts only expenses and income: transfers
    // and debts move money between places but aren't money in or out.
    const walletScope$ = combineLatest([
      this.walletFilter$,
      this.walletService.wallets$.pipe(startWith([] as WalletRecord[])),
    ]);

    const filteredExpenses$ = combineLatest([this.expenseService.getExpenses(), profileCurrency$, walletScope$]).pipe(
      map(([expenses, currency, [walletId, wallets]]) =>
        filterByWallet(currency ? expenses.filter(e => e.currency === currency) : expenses, walletId, wallets))
    );

    const filteredIncomes$ = combineLatest([this.incomeService.getIncomes(), profileCurrency$, walletScope$]).pipe(
      map(([incomes, currency, [walletId, wallets]]) =>
        filterByWallet(currency ? incomes.filter(i => i.currency === currency) : incomes, walletId, wallets))
    );

    const profitLossData$ = this.profitLossService.getProfitLossData(
      filteredExpenses$,
      filteredIncomes$,
      dateRange$
    ).pipe(shareReplay(1));

    this.dailyCashFlow$ = profitLossData$.pipe(map((data) => data.dailyCashFlow));

    this.view$ = combineLatest([this.dailyCashFlow$, profileCurrency$]).pipe(
      map(([cashFlows, currency]) => this.buildView(cashFlows, currency)),
      shareReplay(1)
    );
  }

  ngOnInit(): void {
    Chart.defaults.font.family = 'MyanmarUIFont, Arial, sans-serif';
    Chart.defaults.color = '#6b7280';

    this.subscriptions.add(
      this.authService.userProfile$.subscribe((profile) => {
        this.userProfile = profile;
        if (profile) {
          const key = this.getSpaceModeKey(profile);
          if (key !== this.activeSpaceModeKey) {
            this.activeSpaceModeKey = key;
            this.walletFilter$.next('');

            const budgetPeriod = profile.budgetPeriod;
            let dateFilter: string;
            switch (budgetPeriod) {
              case 'yearly':  dateFilter = 'currentYear';  break;
              case 'monthly': dateFilter = 'currentMonth'; break;
              case 'weekly':  dateFilter = 'currentWeek';  break;
              case 'custom':
                if (profile.budgetStartDate && profile.budgetEndDate) {
                  this.startDate = profile.budgetStartDate;
                  this.endDate = profile.budgetEndDate;
                  dateFilter = 'custom';
                } else {
                  dateFilter = 'currentMonth';
                }
                break;
              default: dateFilter = 'currentMonth';
            }
            this.setDateFilter(dateFilter, true);
          }
        }
        this.cdr.markForCheck();
      })
    );

    this.subscriptions.add(
      this.dailyCashFlow$.subscribe((cashFlows) => {
        this.cdr.markForCheck();
        this.latestCashFlows = cashFlows;
        setTimeout(() => this.renderChart(cashFlows), 0);
      })
    );

    this.themeObserver = new MutationObserver(() => {
      this.dailyCashFlow$.pipe(take(1)).subscribe((cashFlows) => this.renderChart(cashFlows));
    });
    this.themeObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class'],
    });
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    this.chartInstance?.destroy();
    this.themeObserver?.disconnect();
  }

  private getSpaceModeKey(profile: UserProfile | null): string {
    if (!profile) return 'none';
    const type = profile.currentSpaceType || profile.accountType || 'personal';
    const id = profile.currentSpaceId || profile.groupId || profile.personalSpaceId || profile.uid;
    return `${type}:${id}`;
  }

  setDateFilter(filter: string, isInitialLoad: boolean = false): void {
    const mode = filter === 'today' ? 'today'
      : filter === 'currentWeek' ? 'week'
      : filter === 'currentMonth' ? 'month'
      : 'custom';
    this.dateFilterMode = mode;
    this.showCustomDatePicker = mode === 'custom';

    // Older budget-period presets (yearly, last month, etc.) no longer have
    // their own tab. Preserve their exact range and expose it as Custom.
    if (mode === 'custom' && filter !== 'custom') {
      const presetRange = this.dateFilterService.getDateRange(this.datePipe, filter, this.startDate, this.endDate);
      this.startDate = presetRange.start;
      this.endDate = presetRange.end;
      filter = 'custom';
    }
    this.selectedDateFilter = filter;
    this.visibleDayCount = this.initialDayCount;

    if (filter === 'custom' && !isInitialLoad) {
      if (!this.startDate) {
        const oneYearAgo = new Date();
        oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
        this.startDate = this.datePipe.transform(oneYearAgo, 'yyyy-MM-dd') || '';
      }
      if (!this.endDate) {
        this.endDate = this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '';
      }
    }

    const dateRange = this.dateFilterService.getDateRange(
      this.datePipe,
      filter,
      this.startDate,
      this.endDate
    );

    if (
      this._startDate$.getValue() !== dateRange.start ||
      this._endDate$.getValue() !== dateRange.end ||
      this._selectedDateRange$.getValue() !== filter
    ) {
      this._startDate$.next(dateRange.start);
      this._endDate$.next(dateRange.end);
      this._selectedDateRange$.next(filter);
    }
    this.cdr.markForCheck();
  }

  getDateFilterIndex(): number {
    return ['today', 'week', 'month', 'custom'].indexOf(this.dateFilterMode);
  }

  setDateFilterMode(mode: 'today' | 'week' | 'month' | 'custom'): void {
    if (mode === 'custom') {
      this.selectCustomDateFilter();
      return;
    }
    const filter = mode === 'today' ? 'today'
      : mode === 'week' ? 'currentWeek'
      : 'currentMonth';
    this.setDateFilter(filter);
  }

  // Custom tab: apply the profile's custom budget period straight away; with
  // none set, open the picker (dismissing it falls back to the last 12 months).
  private selectCustomDateFilter(): void {
    const budgetPeriodRange = getCustomBudgetPeriodRange(this.userProfile);
    if (budgetPeriodRange) {
      this.applyCustomDateRange(budgetPeriodRange);
      return;
    }
    this.applyDefaultRangeOnDismiss = this.dateFilterMode !== 'custom';
    this.isChoosingDateRange = true;
    // Mount the shared picker so it can position the calendar against its trigger.
    this.cdr.detectChanges();
    this.filterDateRangeInput?.open();
  }

  onDateRangeOpenChange(isOpen: boolean): void {
    this.isChoosingDateRange = isOpen;
    if (isOpen) {
      this.dateRangePicked = false;
      return;
    }
    if (!this.dateRangePicked && this.applyDefaultRangeOnDismiss) {
      this.applyCustomDateRange(getDefaultCustomDateRange(this.userProfile));
    }
    this.applyDefaultRangeOnDismiss = false;
    this.cdr.markForCheck();
  }

  private applyCustomDateRange({ start, end }: DateRange): void {
    this.startDate = start;
    this.endDate = end;
    this.setDateFilter('custom');
  }

  onCustomDateChange(): void {
    this.dateRangePicked = true;
    if (this.startDate && this.endDate) {
      this.setDateFilter('custom');
    }
  }

  // Shared formatter (DESIGN.md §8): follows the app language — this used
  // DatePipe's default English locale ("December 2026" on a Myanmar UI).
  getFilterLabel(): string {
    return formatDateFilterLabel(
      this.dateFilterMode,
      this.translate.currentLang || this.translate.getDefaultLang(),
      this.startDate,
      this.endDate,
    );
  }

  trackByKey(index: number, item: { key: string }): string {
    return item.key;
  }

  trackByDailyCashFlow(index: number, flow: DailyCashFlowData): string {
    return `${flow.date}_${flow.currency}_${index}`;
  }

  /** "6 Nov · Thursday" — one line, so Burmese script never stacks/overlaps.
   * (formatLocalizedDate ignores custom formats for Burmese.) */
  getDayLabel(date: string): string {
    const d = new Date(`${date}T00:00:00`);
    const lang = this.translate.currentLang;
    if (lang === 'my') {
      const month = this.datePipe.transform(d, 'MMM', undefined, 'en') || '';
      const monthMy = BURMESE_MONTH_ABBREVIATIONS[month as keyof typeof BURMESE_MONTH_ABBREVIATIONS] || month;
      const weekday = BURMESE_DAY_NAMES[d.getDay()].replace(/နေ့$/, '');
      return `${this.formatService.formatCount(d.getDate())} ${monthMy} · ${weekday}`;
    }
    try {
      return this.datePipe.transform(d, 'd MMM · EEEE', undefined, lang) || date;
    } catch {
      return this.datePipe.transform(d, 'd MMM · EEEE', undefined, 'en') || date;
    }
  }

  toggleAllDays(total: number): void {
    this.visibleDayCount = this.visibleDayCount < total ? total : this.initialDayCount;
  }

  private buildView(cashFlows: DailyCashFlowData[], profileCurrency: string | null): CashFlowView {
    // The data is already filtered to the profile currency upstream.
    const currency = profileCurrency || cashFlows[0]?.currency || 'MMK';
    const days = cashFlows
      .filter((f) => f.currency === currency)
      .sort((a, b) => b.date.localeCompare(a.date));

    let cashIn = 0;
    let cashOut = 0;
    let best: DailyCashFlowData | null = null;
    let worst: DailyCashFlowData | null = null;
    for (const day of days) {
      cashIn += day.cashIn;
      cashOut += day.cashOut;
      if (!best || day.netCashFlow > best.netCashFlow) best = day;
      if (!worst || day.netCashFlow < worst.netCashFlow) worst = day;
    }
    const net = cashIn - cashOut;

    return {
      currency,
      cashIn,
      cashOut,
      net,
      ratio: cashIn > 0 ? Math.round((cashOut / cashIn) * 100) : null,
      days,
      avgNet: days.length ? net / days.length : 0,
      best,
      worst,
    };
  }

  private renderChart(cashFlows: DailyCashFlowData[]): void {
    const canvas = this.cashFlowChartCanvas?.nativeElement;
    if (!canvas) return;

    if (this.chartInstance) {
      this.chartInstance.destroy();
      this.chartInstance = undefined;
    }

    if (cashFlows.length === 0) return;

    const sorted = [...cashFlows].sort(
      (a, b) => a.date.localeCompare(b.date) || a.currency.localeCompare(b.currency)
    );
    const labels = sorted.map((f) => this.formatService.formatMobileDate(f.date));

    // Read the app's own theme tokens so the chart matches the cards.
    const css = getComputedStyle(document.body);
    const token = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
    const isLight = document.body.classList.contains('light-mode');
    const inColor = token('--income-color', isLight ? '#00b894' : '#34d399');
    const outColor = token('--loss-color', isLight ? '#e0524a' : '#f87171');
    const netColor = token('--accent', isLight ? '#0b74ff' : '#60a5fa');
    const gridColor = isLight ? 'rgba(15, 23, 42, 0.06)' : 'rgba(255, 255, 255, 0.06)';
    const tickColor = isLight ? '#64748b' : '#8a9bbd';
    const font = 'MyanmarUIFont, Arial, sans-serif';
    const currency = this.userProfile?.currency;
    const component = this;

    this.chartInstance = new Chart(canvas, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            type: 'bar',
            label: this.translate.instant('CASH_IN'),
            data: sorted.map((f) => f.cashIn),
            backgroundColor: inColor,
            borderRadius: 6,
            maxBarThickness: 18,
            order: 2,
          },
          {
            type: 'bar',
            label: this.translate.instant('CASH_OUT'),
            data: sorted.map((f) => f.cashOut),
            backgroundColor: outColor,
            borderRadius: 6,
            maxBarThickness: 18,
            order: 2,
          },
          {
            type: 'line',
            label: this.translate.instant('NET_CASH_FLOW'),
            data: sorted.map((f) => f.netCashFlow),
            borderColor: netColor,
            backgroundColor: netColor,
            borderWidth: 2,
            tension: 0.35,
            pointRadius: sorted.length > 20 ? 0 : 3,
            pointHoverRadius: 4,
            order: 1,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            display: true,
            position: 'bottom',
            labels: {
              usePointStyle: true,
              pointStyle: 'circle',
              boxWidth: 8,
              boxHeight: 8,
              padding: 14,
              color: tickColor,
              font: { family: font, size: 11 },
            },
          },
          tooltip: {
            callbacks: {
              label: (ctx) => ` ${ctx.dataset.label}: ${component.formatService.formatAmountShort(ctx.parsed.y as number, currency, false)}`,
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            border: { display: false },
            ticks: {
              color: tickColor,
              font: { family: font, size: 10 },
              maxRotation: 0,
              autoSkip: true,
              maxTicksLimit: 7,
            },
          },
          y: {
            beginAtZero: true,
            grid: { color: gridColor },
            border: { display: false },
            ticks: {
              color: tickColor,
              font: { family: font, size: 10 },
              maxTicksLimit: 5,
              callback: (value) => component.formatService.formatAmountShort(value as number, currency, false),
            },
          },
        },
      },
    });
  }
}
