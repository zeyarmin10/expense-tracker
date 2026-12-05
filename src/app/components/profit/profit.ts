import {
  Component,
  OnInit,
  inject,
  ViewChild,
  OnDestroy,
  ElementRef,
  ChangeDetectorRef,
  ChangeDetectionStrategy,
  HostListener,
} from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  FormBuilder,
  FormGroup,
  ReactiveFormsModule,
  Validators,
  FormsModule,
} from '@angular/forms';
import {
  Observable,
  BehaviorSubject,
  Subscription,
  combineLatest,
  map,
  switchMap,
  shareReplay,
  take,
  filter,
  distinctUntilChanged,
} from 'rxjs';
import { ServiceIExpense } from '../../services/expense'; // Assuming types are kept here
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { ServiceIIncome, IncomeService } from '../../services/income';
import { DEFAULT_WALLET_ID, WalletService } from '../../services/wallet.service';
import { WalletPickerComponent } from '../common/wallet-picker/wallet-picker.component';
import { RepeatPickerComponent, RepeatSettings } from '../common/repeat-picker/repeat-picker.component';
import { RecurringService } from '../../services/recurring.service';
import { CategoryService, ServiceICategory } from '../../services/category';
import { LucideAngularModule } from 'lucide-angular';
import { getIconData } from '../../utils/category-icons';
import {
  TrendingUp, TrendingDown, Banknote, ShoppingCart, ChartLine,
  ChartColumn, ChevronDown, ChevronRight, Save, Trash2,
  Plus, X, CalendarDays, EllipsisVertical, Pencil, RotateCcw,
  LucideIconData,
} from 'lucide-angular';
import { AuthService } from '../../services/auth';
import { Chart, registerables } from 'chart.js';
import {
  UserProfile,
  getCurrentSpaceRole,
  isPersonalContext,
} from '../../services/user-data';
import { AVAILABLE_CURRENCIES } from '../../core/constants/app.constants';

import { FormatService } from '../../services/format.service';
import { DateFilterService, DateRange, getCustomBudgetPeriodRange, getDefaultCustomDateRange } from '../../services/date-filter.service';
import { ExpenseService } from '../../services/expense'; // Added missing import
import { ProfitLossService } from '../../services/profit-loss.service';
import Swal from 'sweetalert2';
import { createAppToast } from '../../services/toast';
import { UserAvatarComponent } from '../common/user-avatar/user-avatar.component';
import { CustomSelectComponent, SelectOption } from '../common/custom-select/custom-select.component';
import { DateRangeInputComponent } from '../common/date-range-input/date-range-input.component';
import { ClampTextComponent } from '../common/clamp-text/clamp-text.component';
import { MobileFullscreenOverlayComponent } from '../common/mobile-fullscreen-overlay/mobile-fullscreen-overlay.component';
import flatpickr from 'flatpickr';
import type { Instance as FlatpickrInstance } from 'flatpickr/dist/types/instance';
import { Burmese } from 'flatpickr/dist/l10n/my';
import { FlatpickrMonthMenu, installFlatpickrMonthMenu } from '../../utils/flatpickr-month-menu';

import { AutoGrowDirective } from '../../directives/auto-grow.directive';
import { SwipeToCloseDirective } from '../../directives/swipe-to-close.directive';
import { RowMenuComponent } from '../common/row-menu/row-menu.component';
import { AvatarTipComponent } from '../common/avatar-tip/avatar-tip.component';
Chart.register(...registerables);

const Toast = createAppToast();

// Type alias for clarity
type CurrencyMap = { [currency: string]: number };

interface IncomeDateGroup {
  date: string;
  incomes: ServiceIIncome[];
  count: number;
  totalsByCurrency: CurrencyMap;
}

@Component({
  selector: 'app-profit',
  standalone: true,
  imports: [AvatarTipComponent, RowMenuComponent, SwipeToCloseDirective, AutoGrowDirective, 
    CommonModule,
    RouterLink,
    ReactiveFormsModule,
    TranslateModule,
    FormsModule,
    UserAvatarComponent,
    LucideAngularModule,
    CustomSelectComponent,
    DateRangeInputComponent,
    ClampTextComponent,
    MobileFullscreenOverlayComponent,
    WalletPickerComponent,
    RepeatPickerComponent,
  ],
  providers: [DatePipe],
  templateUrl: './profit.html',
  styleUrls: ['./profit.css', '../expense/expense.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Profit implements OnInit, OnDestroy {
  // --- Dependency Injection ---
  private fb = inject(FormBuilder);
  private walletService = inject(WalletService);
  private recurringService = inject(RecurringService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  /** "Repeat" choice for a new personal income; null = once. */
  repeatSettings: RepeatSettings | null = null;
  private dateFilterService = inject(DateFilterService);
  public datePipe = inject(DatePipe);
  private expenseService = inject(ExpenseService);
  private incomeService = inject(IncomeService);
  private translate = inject(TranslateService);
  private authService = inject(AuthService);
  private cdr = inject(ChangeDetectorRef);
  public formatService = inject(FormatService);
  private profitLossService = inject(ProfitLossService);
  private categoryService = inject(CategoryService);

  categoryList: ServiceICategory[] = [];

  getIconForCategory(categoryName: string) {
    return getIconData(this.categoryList.find(c => c.name === categoryName)?.icon);
  }

  // --- View Children ---
  @ViewChild('profitChartCanvas')
  private profitChartCanvas!: ElementRef<HTMLCanvasElement>;

  // --- Form and Data Observables ---
  incomeForm: FormGroup;
  userProfile: UserProfile | null = null;
  private activeSpaceModeKey: string | null = null;
  availableCurrencies = AVAILABLE_CURRENCIES;
  public userRole: string | null = null;

  private refreshIncomes$ = new BehaviorSubject<void>(undefined);

  // Observables for filtered data (likely provided by ProfitLossService)
  incomes$!: Observable<ServiceIIncome[]>;
  groupedIncomes$!: Observable<IncomeDateGroup[]>;

  // Observables for calculated totals (likely provided by ProfitLossService)
  totalExpensesByCurrency$!: Observable<CurrencyMap>;
  totalIncomesByCurrency$!: Observable<CurrencyMap>;
  totalProfitLossByCurrency$!: Observable<CurrencyMap>;

  // Chart data observables
  profitChartData$!: Observable<any>;
  hasChartData$!: Observable<boolean>;
  hasIncomeData$!: Observable<boolean>;
  private profitChartInstance: Chart | undefined;
  private themeObserver: MutationObserver | undefined;

  // --- Date Filtering State ---
  private _selectedDateRange$ = new BehaviorSubject<string>('currentMonth');
  private _startDate$ = new BehaviorSubject<string>('');
  private _endDate$ = new BehaviorSubject<string>('');

  selectedDateFilter: string = 'currentMonth';
  showCustomDatePicker = false;
  dateFilterOptions: SelectOption[] = [];
  startDate: string = '';
  endDate: string = '';
  @ViewChild('filterDateRangeInput') private filterDateRangeInput?: DateRangeInputComponent;
  isChoosingDateRange = false;
  private dateRangePicked = false;
  private applyDefaultRangeOnDismiss = false;

  // --- State for Modals/Visibility ---
  private subscriptions: Subscription = new Subscription();

  // Income now follows Expense's list-first layout, so its records are
  // immediately available rather than hidden behind a collapsed panel.
  isRecordedIncomesCollapsed: boolean = false;

  // ── Add/Edit Income FAB + Bottom-sheet Modal ──
  isAddModalOpen = false;
  private addModalHistoryActive = false;
  isSubmittingIncome = false;
  isDatePickerOpen = false;
  datePickerAdjustmentNotice = false;
  private datePickerAdjustmentNoticeTimer: number | null = null;
  // Non-null while the modal is editing an existing record instead of
  // adding a new one — same pattern as expense.ts's editingExpense.
  editingIncome: ServiceIIncome | null = null;
  private datePickerFp: FlatpickrInstance | null = null;
  private datePickerMonthMenu: FlatpickrMonthMenu | null = null;
  get canManageProfitActions(): boolean {
    if (!this.userProfile) return false;
    if (this.userProfile.accountType === 'personal') return true;
    const role = getCurrentSpaceRole(this.userProfile);
    return role === 'admin' || role === 'owner' || role === 'member';
  }
  get canDeleteIncome(): boolean {
    if (!this.userProfile) return false;
    if (this.userProfile.accountType === 'personal') return true;
    const role = getCurrentSpaceRole(this.userProfile);
    return role === 'admin' || role === 'owner';
  }
  get isGroupUser(): boolean {
    return this.userProfile?.accountType === 'group';
  }

  // Row actions — three-dot floating menu instead of row-click-to-edit,
  // since the fixed-width mobile table columns left no room for a visible
  // inline delete button. Same floating-menu pattern as category.ts. The
  // menu is position: fixed (see profit.css) so it can escape the table's
  // own clipping, which means its coordinates are viewport-relative and
  // have to be recomputed on scroll/resize — a fixed element doesn't move
  // with the page on its own, so without this it was left stranded at the
  // old spot as soon as the page scrolled.
  openMenuId: string | null = null;
  openMenuButton: HTMLElement | null = null;
  menuX = 0;
  menuY = 0;

  toggleIncomeMenu(id: string, event: MouseEvent): void {
    event.stopPropagation();
    if (this.openMenuId === id) {
      this.openMenuId = null;
      this.openMenuButton = null;
      return;
    }
    this.openMenuButton = event.currentTarget as HTMLElement;
    this.openMenuId = id;
    this.positionMenu();
  }

  private positionMenu(): void {
    if (!this.openMenuButton) return;
    const rect = this.openMenuButton.getBoundingClientRect();
    this.menuY = rect.bottom + 4;
    this.menuX = rect.right - 128;
  }

  @HostListener('window:scroll')
  @HostListener('window:resize')
  onWindowScrollOrResize(): void {
    if (this.openMenuId) {
      this.positionMenu();
    }
  }

  @HostListener('document:click')
  onDocumentClick(): void {
    this.openMenuId = null;
    this.openMenuButton = null;
  }

  readonly iconChartLine = ChartLine;
  readonly iconBanknote = Banknote;
  readonly iconShoppingCart = ShoppingCart;
  readonly iconChevronDown = ChevronDown;
  readonly iconChevronRight = ChevronRight;
  readonly iconRotateCcw = RotateCcw;
  readonly iconSave = Save;
  readonly iconTrash2 = Trash2;
  readonly iconMoreVertical = EllipsisVertical;
  readonly iconPen = Pencil;
  readonly iconChartColumn = ChartColumn;
  readonly iconPlus = Plus;
  readonly iconX = X;
  readonly iconCalendarDays = CalendarDays;
  readonly iconTrendingUp = TrendingUp;
  readonly iconTrendingDown = TrendingDown;

  // ── Comma formatting ──────────────────────────
  incomeAmountDisplay: string = '';

  formatWithCommas(value: number | string | null): string {
    if (value === null || value === undefined || value === '') return '';
    const num = typeof value === 'string' ? parseFloat(value.replace(/,/g, '')) : value;
    if (isNaN(num)) return '';
    const parts = num.toString().split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return parts.join('.');
  }

  onIncomeAmountInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    let raw = input.value.replace(/[^\d.]/g, '');
    const parts = raw.split('.');
    if (parts.length > 2) raw = parts[0] + '.' + parts.slice(1).join('');
    const numericValue = parseFloat(raw.replace(/,/g, '')) || null;
    this.incomeForm.get('amount')?.setValue(numericValue, { emitEvent: true });
    const intPart = (raw.split('.')[0] || '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const decPart = raw.includes('.') ? '.' + (raw.split('.')[1] || '') : '';
    this.incomeAmountDisplay = intPart + decPart;
    input.value = this.incomeAmountDisplay;
  }

  formatCount(n: number): string {
    return this.formatService.formatCount(n);
  }

  constructor() {
    this.incomeForm = this.fb.group({
      description: ['', Validators.maxLength(250)],
      amount: ['', [Validators.required, Validators.min(0.01), Validators.max(999999999)]],
      currency: ['MMK', Validators.required],
      date: [
        this.datePipe.transform(new Date(), 'yyyy-MM-dd'),
        Validators.required,
      ],
      // Personal space only; the picker stays hidden until a second wallet exists.
      walletId: [DEFAULT_WALLET_ID],
    });

    const oneYearAgo = new Date();
    oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
    this.startDate = this.datePipe.transform(oneYearAgo, 'yyyy-MM-dd') || '';
    this.endDate = this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '';

    this._startDate$.next(this.startDate);
    this._endDate$.next(this.endDate);

    const dateRange$ = combineLatest([
      this._selectedDateRange$,
      this._startDate$,
      this._endDate$,
    ]).pipe(
      map(([dateRange, startDate, endDate]) =>
        this.dateFilterService.getDateRange(
          this.datePipe,
          dateRange,
          startDate,
          endDate
        )
      )
    );

    const incomesData$ = this.refreshIncomes$.pipe(
      switchMap(() => this.incomeService.getIncomes())
    );

    const profileCurrency$ = this.authService.userProfile$.pipe(
      map(profile => profile?.currency ?? null)
    );

    const filteredExpenses$ = combineLatest([this.expenseService.getExpenses(), profileCurrency$]).pipe(
      map(([expenses, currency]) => currency ? expenses.filter(e => e.currency === currency) : expenses)
    );

    const filteredIncomes$ = combineLatest([incomesData$, profileCurrency$]).pipe(
      map(([incomes, currency]) => currency ? incomes.filter(i => i.currency === currency) : incomes)
    );

    const profitLossData$ = this.profitLossService.getProfitLossData(
      filteredExpenses$,
      filteredIncomes$,
      dateRange$
    ).pipe(shareReplay(1));

    this.incomes$ = profitLossData$.pipe(
      map((data) =>
        [...data.incomes]
          .sort((a, b) => (new Date(b.date ?? 0).getTime()) - (new Date(a.date ?? 0).getTime()))
      )
    );
    this.groupedIncomes$ = this.incomes$.pipe(
      map((incomes) => {
        const groups = new Map<string, IncomeDateGroup>();
        incomes.forEach((income) => {
          const date = income.date || '';
          let group = groups.get(date);
          if (!group) {
            group = { date, incomes: [], count: 0, totalsByCurrency: {} };
            groups.set(date, group);
          }
          group.incomes.push(income);
          group.count += 1;
          const currency = income.currency || this.userProfile?.currency || 'MMK';
          group.totalsByCurrency[currency] = (group.totalsByCurrency[currency] || 0) + (Number(income.amount) || 0);
        });
        return [...groups.values()].sort((a, b) => b.date.localeCompare(a.date));
      }),
    );
    this.totalExpensesByCurrency$ = profitLossData$.pipe(
      map((data) => data.totalExpenses)
    );
    this.totalIncomesByCurrency$ = profitLossData$.pipe(
      map((data) => data.totalIncomes)
    );
    this.totalProfitLossByCurrency$ = profitLossData$.pipe(
      map((data) => data.profitLoss)
    );

    // Chart Data Generation
    this.profitChartData$ = profitLossData$.pipe(
      map(({ incomes, expenses }) => {
        const totalIncome = incomes.reduce(
          (sum: number, income: ServiceIIncome) => sum + income.amount,
          0
        );
        const totalExpense = expenses.reduce(
          (sum: number, expense: ServiceIExpense) => sum + expense.totalCost,
          0
        );
        const profit = totalIncome - totalExpense;

        // Determine the label and color based on profit value
        const profitLossLabel =
          profit >= 0
            ? this.translate.instant('PROFIT')
            : this.translate.instant('LOSS');
        const profitLossColor =
          profit >= 0 ? 'rgba(52,211,153,0.35)' : 'rgba(248,113,113,0.35)';
        const profitLossBorderColor =
          profit >= 0 ? 'rgba(52,211,153,1)' : 'rgba(248,113,113,1)';

        return {
          labels: [
            this.translate.instant('REVENUE'),
            this.translate.instant('EXPENSE'),
            profitLossLabel,
          ],
          datasets: [
            {
              label: this.translate.instant('SUMMARY'),
              data: [totalIncome, totalExpense, profit],
              backgroundColor: [
                'rgba(52,211,153,0.35)', // Income
                'rgba(244,177,26,0.35)', // Expense
                profitLossColor, // Profit/Loss
              ],
              borderColor: [
                'rgba(52,211,153,1)',
                'rgba(244,177,26,1)',
                profitLossBorderColor,
              ],
              borderWidth: 1,
            },
          ],
        };
      })
    );

    this.hasIncomeData$ = this.totalIncomesByCurrency$.pipe(
      map(totals => totals != null && Object.keys(totals).length > 0)
    );

    this.hasChartData$ = this.profitChartData$.pipe(
      map((data) => data.datasets[0].data.some((val: number) => val > 0))
    );
  }

  // --- Lifecycle Hooks ---

  ngOnInit(): void {
    this.subscriptions.add(
      this.categoryService.getCategories().subscribe(cats => { this.categoryList = cats; this.cdr.markForCheck(); })
    );
    this.subscriptions.add(
      this.translate.stream([
        'CURRENT_WEEK', 'LAST_30_DAYS', 'CURRENT_MONTH', 'LAST_MONTH',
        'LAST_SIX_MONTHS', 'CURRENT_YEAR', 'LAST_YEAR', 'CUSTOM_DATE',
      ]).subscribe(t => {
        this.dateFilterOptions = [
          { value: 'currentWeek',   label: t['CURRENT_WEEK'] },
          { value: 'last30Days',    label: t['LAST_30_DAYS'] },
          { value: 'currentMonth',  label: t['CURRENT_MONTH'] },
          { value: 'lastMonth',     label: t['LAST_MONTH'] },
          { value: 'lastSixMonths', label: t['LAST_SIX_MONTHS'] },
          { value: 'currentYear',   label: t['CURRENT_YEAR'] },
          { value: 'lastYear',      label: t['LAST_YEAR'] },
          { value: 'custom',        label: t['CUSTOM_DATE'] },
        ];
        this.cdr.markForCheck();
      })
    );
    // Disable form control for currency as it's set from user profile
    this.incomeForm.controls['currency'].disable();
    Chart.defaults.font.family = 'MyanmarUIFont, Arial, sans-serif';
    Chart.defaults.color = '#6b7280';

    // Set initial date range for display/input fields
    const initialRange = this.dateFilterService.getDateRange(
      this.datePipe,
      'custom'
    );

    this.startDate = initialRange.start;
    this.endDate = initialRange.end;
    this._startDate$.next(this.startDate);
    this._endDate$.next(this.endDate);

    this.initLanguageAndUserProfile();
    this.initChartSubscription();
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    if (this.profitChartInstance) {
      this.profitChartInstance.destroy();
      this.profitChartInstance = undefined;
    }
    this.themeObserver?.disconnect();
    this.destroyDatePickerFlatpickr();
    document.body.classList.remove('pnl-add-modal-open');
  }

  // --- Initialization Methods ---

  private initLanguageAndUserProfile(): void {
    const storedLang = localStorage.getItem('selectedLanguage');
    if (storedLang) {
      this.translate.use(storedLang);
    } else {
      const browserLang = this.translate.getBrowserLang();
      this.translate.use(
        browserLang && browserLang.match(/my|en/) ? browserLang : 'my'
      );
    }

    this.subscriptions.add(
      this.translate.onLangChange.subscribe(() => {
        this.cdr.detectChanges();
      })
    );

    // ?add=<n> (the home-screen widget, via QuickAddLinkService) opens the
    // add form once the profile is known (it decides canManageProfitActions).
    this.subscriptions.add(
      combineLatest([
        this.route.queryParamMap.pipe(map(p => p.get('add'))),
        this.authService.userProfile$.pipe(filter(profile => !!profile)),
      ]).pipe(
        map(([add]) => add),
        filter((add): add is string => !!add),
        distinctUntilChanged(),
      ).subscribe(() => {
        // Drop the param first, so Back from the form doesn't reopen it.
        void this.router.navigate([], { relativeTo: this.route, queryParams: { add: null }, queryParamsHandling: 'merge', replaceUrl: true })
          .then(() => {
            if (!this.isAddModalOpen) this.openAddModal();
            this.cdr.markForCheck();
          });
      })
    );

    const profileSubscription = this.authService.userProfile$.subscribe((profile) => {
        this.userProfile = profile;
        if(profile) {
          const key = this.getSpaceModeKey(profile);
          if (key !== this.activeSpaceModeKey) {
            this.activeSpaceModeKey = key;
            this.refreshIncomes$.next();
            this.resetForm();

            const budgetPeriod = profile?.budgetPeriod;
            let dateFilter: string;
            switch (budgetPeriod) {
              case 'yearly':  dateFilter = 'currentYear';  break;
              case 'monthly': dateFilter = 'currentMonth'; break;
              case 'weekly':  dateFilter = 'currentWeek';  break;
              case 'custom':
                if (profile?.budgetStartDate && profile?.budgetEndDate) {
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
          const defaultCurrency = profile?.currency || 'MMK';
          this.incomeForm.get('currency')?.setValue(defaultCurrency);

          this.userRole = getCurrentSpaceRole(profile);
      }
      this.cdr.markForCheck();
    });
    this.subscriptions.add(profileSubscription);
  }

  setDateFilter(filter: string, isInitialLoad: boolean = false): void {
    this.selectedDateFilter = filter;
    // This is also called during initial custom-budget-period setup, not
    // only from a tab click, so keep the picker visible in both paths.
    this.showCustomDatePicker = filter === 'custom';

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

  setIncomeDateFilterMode(mode: 'today' | 'week' | 'month' | 'custom'): void {
    if (mode === 'custom') {
      this.selectCustomDateFilter();
      return;
    }
    const filterByMode = {
      today: 'today',
      week: 'currentWeek',
      month: 'currentMonth',
      custom: 'custom',
    } as const;
    this.setDateFilter(filterByMode[mode]);
    this.cdr.markForCheck();
  }

  getIncomeDateFilterIndex(): number {
    switch (this.selectedDateFilter) {
      case 'today': return 0;
      case 'currentWeek': return 1;
      case 'currentMonth': return 2;
      default: return 3;
    }
  }

  isIncomeCustomFilter(): boolean {
    return !['today', 'currentWeek', 'currentMonth'].includes(this.selectedDateFilter);
  }

  resetIncomeDateFilter(): void {
    this.setIncomeDateFilterMode('today');
  }

  // Custom tab: apply the profile's custom budget period straight away; with
  // none set, open the picker (dismissing it falls back to the last 12 months).
  private selectCustomDateFilter(): void {
    const budgetPeriodRange = getCustomBudgetPeriodRange(this.userProfile);
    if (budgetPeriodRange) {
      this.applyCustomDateRange(budgetPeriodRange);
      return;
    }
    this.applyDefaultRangeOnDismiss = !this.isIncomeCustomFilter();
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

  onIncomeCustomDateChange(): void {
    this.dateRangePicked = true;
    this.setDateFilter('custom');
  }

  getIncomeFilterLabel(): string {
    const range = this.dateFilterService.getDateRange(
      this.datePipe,
      this.selectedDateFilter,
      this.startDate,
      this.endDate,
    );
    if (range.start === range.end) return this.formatService.formatLocalizedDate(range.start);
    return `${this.formatService.formatLocalizedDate(range.start)} – ${this.formatService.formatLocalizedDate(range.end)}`;
  }

  private initChartSubscription(): void {
    this.subscriptions.add(
      this.profitChartData$.subscribe((data) => {
        this.cdr.detectChanges();
        this.renderProfitChart(data);
      })
    );

    // P1: use take(1) so each theme-change creates at most one emission, not an ever-growing leak
    this.themeObserver = new MutationObserver(() => {
      this.profitChartData$.pipe(take(1)).subscribe((data) => {
        if (data) this.renderProfitChart(data);
      });
    });
    this.themeObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class'],
    });
  }

  // --- Income Management ---

  onSubmitIncome(): void {
    if (!this.canManageProfitActions || this.isSubmittingIncome) {
      return;
    }
    const defaultCurrency = this.userProfile?.currency || 'MMK';

    if (!this.incomeForm.valid) {
      return;
    }

    const incomeData: any = {
      description: (this.incomeForm.value.description || '').trim(),
      amount: this.incomeForm.value.amount,
      currency: defaultCurrency,
      date: this.incomeForm.value.date,
      ...(this.isPersonalIncomeSpace ? { walletId: this.incomeForm.value.walletId || DEFAULT_WALLET_ID } : {}),
    };
    // On edit, only send walletId when it changed: an old record has none, and
    // sending 'cash' for it would turn an untouched edit into a real one.
    if (this.editingIncome && incomeData.walletId === (this.editingIncome.walletId || DEFAULT_WALLET_ID)) {
      delete incomeData.walletId;
    }

    const editingId = this.editingIncome?.id;
    if (!editingId && this.isPersonalIncomeSpace) {
      this.walletService.rememberWallet(this.userProfile?.uid, incomeData.walletId);
    }
    const repeat = !editingId && this.isPersonalIncomeSpace ? this.repeatSettings : null;
    const savePromise = editingId
      ? this.incomeService.updateIncome(editingId, incomeData)
      : this.incomeService.addIncome(incomeData).then(async status => {
        if (!repeat) return status;
        try {
          // The income just saved is the first occurrence; the rule starts after it.
          await this.recurringService.createRule({
            kind: 'income',
            title: incomeData.description,
            amount: Number(incomeData.amount) || 0,
            walletId: incomeData.walletId || DEFAULT_WALLET_ID,
            frequency: repeat.frequency,
            mode: repeat.mode,
            startDate: incomeData.date,
          });
        } catch (error) {
          // The income itself is saved, so don't fail the whole save (a retry would add it twice).
          console.error('Recurring rule:', error);
          Toast.fire({ icon: 'error', title: this.translate.instant('RECURRING_ERROR_SAVE') });
        }
        return status;
      });
    const successKey = editingId ? 'INCOME_UPDATE_SUCCESS' : 'INCOME_SAVE_SUCCESS';

    this.isSubmittingIncome = true;
    savePromise
      .then((saveStatus) => {
        // Saved without changing anything: say so instead of "updated".
        Toast.fire(saveStatus === 'unchanged' ? { icon: 'info', title: this.translate.instant('NO_CHANGES_MADE') } : { icon: 'success', title: this.translate.instant(successKey) });
        this.refreshIncomes$.next();
        this.closeAddModal(); // also clears editingIncome + resets the form
      })
      .catch((error) => {
        console.error('Error saving income:', error);
        Toast.fire({
          icon: 'error',
          title: typeof error?.message === 'string' && error.message.startsWith('STOCK_')
            ? this.translate.instant(error.message)
            : error.message || this.translate.instant('INCOME_SAVE_ERROR')
        });
      })
      .finally(() => {
        this.isSubmittingIncome = false;
      });
  }

  // ── Edit — reuses the Add-Income modal (same pattern as expense.ts's
  //    startEdit/editingExpense), instead of a separate dialog. ──
  startEditIncome(income: ServiceIIncome): void {
    if (!this.canManageProfitActions) {
      return;
    }
    this.editingIncome = income;
    this.incomeAmountDisplay = income.amount > 0 ? this.formatWithCommas(income.amount) : '';
    this.incomeForm.patchValue({
      description: income.description || '',
      amount: income.amount,
      date: income.date,
      walletId: income.walletId || DEFAULT_WALLET_ID,
    });
    this.isAddModalOpen = true;
    this.addModalHistoryActive = true;
    history.pushState(null, '');
    this.closeDatePicker();
    document.body.classList.add('pnl-add-modal-open');
  }

  confirmDeleteIncome(incomeId: string | undefined): void {
    if (!this.canDeleteIncome) {
      return;
    }
    if (incomeId) {
        Swal.fire({
            title: this.translate.instant('CONFIRM_DELETE_TITLE'),
            text: this.translate.instant('CONFIRM_DELETE_INCOME'),
            icon: 'warning',
            showCancelButton: true,
            confirmButtonText: this.translate.instant('DELETE_BUTTON'),
            cancelButtonText: this.translate.instant('CANCEL_BUTTON'),
            reverseButtons: true
          }).then((result) => {
            if (result.isConfirmed) {
              this.incomeService
                .deleteIncome(incomeId)
                .then(() => {
                  Toast.fire({ icon: 'success', title: this.translate.instant('INCOME_DELETE_SUCCESS') });
                  this.refreshIncomes$.next();
                })
                .catch((error) => {
                    console.error('Error deleting income:', error);
                    Toast.fire({
                        icon: 'error',
                        title: error.message || this.translate.instant('INCOME_DELETE_ERROR')
                      });
                });
            }
          });
    }
  }

  // --- UI/State Management ---

  get isPersonalIncomeSpace(): boolean {
    return isPersonalContext(this.userProfile);
  }

  private getSpaceModeKey(profile: UserProfile | null): string {
    if (!profile) return 'none';
    const type = profile.currentSpaceType || profile.accountType || 'personal';
    const id = profile.currentSpaceId || profile.groupId || profile.personalSpaceId || profile.uid;
    return `${type}:${id}`;
  }

  resetForm(): void {
    const defaultCurrency = this.userProfile?.currency || 'MMK';
    this.editingIncome = null;
    this.incomeAmountDisplay = '';
    this.repeatSettings = null;
    this.incomeForm.reset({
      description: '',
      amount: '',
      currency: defaultCurrency,
      date: this.datePipe.transform(new Date(), 'yyyy-MM-dd'),
      walletId: DEFAULT_WALLET_ID,
    });
    this.cdr.markForCheck();
  }

  toggleVisibility(section: 'recordedIncomes', event?: MouseEvent): void {
    if (section === 'recordedIncomes') {
      this.isRecordedIncomesCollapsed = !this.isRecordedIncomesCollapsed;
      if (!this.isRecordedIncomesCollapsed && event) {
        // The panel's grid-template-rows expand transition (.pnl-panel-body,
        // 0.38s) hasn't grown the page height yet at 50ms, so scrollIntoView
        // would clamp against the still-collapsed (shorter) document and
        // stop short whenever there isn't much content after this panel.
        // Wait for the expand transition to finish so there's room to scroll.
        const toggleEl = event.currentTarget as HTMLElement;
        setTimeout(() => toggleEl.scrollIntoView({ behavior: 'smooth', block: 'start' }), 400);
      }
    }
  }

  openIncomeFormAndFocus(): void {
    this.openAddModal();
  }

  openAddModal(): void {
    if (!this.canManageProfitActions) {
      return;
    }
    this.editingIncome = null;
    // A new income starts on the wallet used last.
    this.incomeForm.patchValue({ walletId: this.walletService.getLastWalletId(this.userProfile?.uid) });
    this.isAddModalOpen = true;
    this.addModalHistoryActive = true;
    history.pushState(null, '');
    this.closeDatePicker();
    document.body.classList.add('pnl-add-modal-open');
  }

  closeAddModal(): void {
    const shouldPopHistory = this.addModalHistoryActive;
    this.addModalHistoryActive = false;
    this.isAddModalOpen = false;
    this.closeDatePicker();
    document.body.classList.remove('pnl-add-modal-open');
    // Always reset — whether closing out of edit mode or just abandoning an
    // in-progress add — so leftover values and touched/invalid validation
    // state never carry over into the next time the modal opens.
    this.resetForm();
    if (shouldPopHistory) history.back();
  }

  @HostListener('window:popstate')
  onPopState(): void {
    if (this.isDatePickerOpen) {
      this.closeDatePicker();
      history.pushState(null, '');
    } else if (this.isAddModalOpen) {
      this.addModalHistoryActive = false;
      this.closeAddModal();
    }
  }

  // ── Date picker (drill-down within the Add-Income modal) ──
  // Not using app-date-input's own bottom-sheet here: that component
  // manages its own history-based close on mobile, and nesting it inside
  // this modal left the picker/backdrop stuck open after selecting a date
  // (same issue documented in expense.ts). This uses flatpickr directly
  // instead, with no separate backdrop/sheet/history of its own.
  openDatePicker(): void {
    this.isDatePickerOpen = true;
    setTimeout(() => this.initDatePickerFlatpickr(), 0);
  }

  closeDatePicker(): void {
    this.isDatePickerOpen = false;
    this.destroyDatePickerFlatpickr();
  }

  private initDatePickerFlatpickr(): void {
    this.destroyDatePickerFlatpickr();
    const container = document.getElementById('pnl-date-picker-container');
    if (!container) return;

    const hiddenInput = document.createElement('input');
    hiddenInput.type = 'text';
    hiddenInput.style.display = 'none';
    container.appendChild(hiddenInput);

    const currentValue = this.incomeForm.get('date')?.value;
    const lang = this.translate.currentLang || this.translate.getDefaultLang();
    const isMy = lang === 'my';
    const myDigits = '၀၁၂၃၄၅၆၇၈၉';

    this.datePickerFp = flatpickr(hiddenInput, {
      inline: true,
      defaultDate: currentValue || undefined,
      maxDate: 'today',
      disableMobile: true,
      locale: isMy ? Burmese : undefined,
      onReady: (_dates, _dateStr, instance) => {
        this.datePickerMonthMenu = installFlatpickrMonthMenu(instance as FlatpickrInstance, {
          showAllMonths: true,
          onMonthAdjusted: () => this.showDatePickerAdjustmentNotice(),
        });
      },
      onDayCreate: (_dates, _dateStr, _fp, dayElem) => {
        if (!isMy) return;
        dayElem.textContent = (dayElem.textContent ?? '').replace(/\d/g, (d: string) => myDigits[+d]);
      },
      onChange: (dates) => {
        if (!dates[0]) return;
        const d = dates[0];
        const str = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        this.incomeForm.get('date')?.setValue(str);
        this.closeDatePicker();
        this.cdr.markForCheck();
      },
    }) as unknown as FlatpickrInstance;
  }

  private destroyDatePickerFlatpickr(): void {
    this.datePickerMonthMenu?.destroy();
    this.datePickerMonthMenu = null;
    if (this.datePickerFp) {
      this.datePickerFp.destroy();
      this.datePickerFp = null;
    }
  }

  private showDatePickerAdjustmentNotice(): void {
    if (this.datePickerAdjustmentNoticeTimer) clearTimeout(this.datePickerAdjustmentNoticeTimer);
    this.datePickerAdjustmentNotice = true;
    this.cdr.markForCheck();
    this.datePickerAdjustmentNoticeTimer = window.setTimeout(() => {
      this.datePickerAdjustmentNotice = false;
      this.cdr.markForCheck();
    }, 3000);
  }

  // --- Formatting and Chart Rendering ---

  

  private renderProfitChart(data: any): void {
    const canvas = this.profitChartCanvas?.nativeElement;
    if (!canvas) return;

    if (this.profitChartInstance) {
      this.profitChartInstance.destroy();
      this.profitChartInstance = undefined;
    }

    const isLight = document.body.classList.contains('light-mode');
    const gridColor = isLight ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.05)';
    const tickColor = isLight ? '#4a5568' : '#6b7280';
    const component = this;

    this.profitChartInstance = new Chart(canvas, {
      type: 'bar',
      data: data,
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          y: {
            beginAtZero: true,
            grid: { color: gridColor },
            ticks: {
              color: tickColor,
              font: { family: 'MyanmarUIFont, Arial, sans-serif', size: 11 },
              callback: function (value: any) {
                const currentLang = component.translate?.currentLang;
                if (currentLang === 'my') {
                  return new Intl.NumberFormat('my-MM', {
                    numberingSystem: 'mymr',
                  }).format(value);
                }
                return new Intl.NumberFormat().format(value);
              },
            },
          },
        },
      },
    });
  }

  // --- Helper Methods for UI Classes ---

  getProfitLossCardClass(profit: CurrencyMap | null | undefined): string {
    if (!profit) {
      return 'profit-loss-card'; // Default to profit
    }
    const totalProfit = Object.values(profit).reduce((sum, value) => sum + value, 0);
    return totalProfit >= 0 ? 'profit-loss-card' : 'profit-loss-card-loss';
  }
  
  getProfitLossIcon(profit: CurrencyMap | null | undefined): LucideIconData {
    if (!profit) return this.iconTrendingUp;
    const totalProfit = Object.values(profit).reduce((sum, value) => sum + value, 0);
    return totalProfit >= 0 ? this.iconTrendingUp : this.iconTrendingDown;
  }
  
  getProfitLossIconClass(profit: CurrencyMap | null | undefined): string {
    if (!profit) {
      return 'text-success';
    }
    const totalProfit = Object.values(profit).reduce((sum, value) => sum + value, 0);
    return totalProfit >= 0 ? 'text-success' : 'text-danger';
  }

  getProfitLossAmountClass(value: number): string {
    return value >= 0 ? 'text-success' : 'text-danger';
  }

  trackByKey(index: number, item: { key: string }): string {
    return item.key;
  }

  trackByIncomeId(index: number, income: ServiceIIncome): string {
    return income.id ?? String(index);
  }

  trackByIncomeGroupDate(index: number, group: IncomeDateGroup): string {
    return group.date || String(index);
  }

}
