import { BrandLoaderComponent } from '../common/brand-loader/brand-loader.component';
import { TONES } from '../../utils/tones';
import {
  Component,
  OnDestroy,
  OnInit,
  inject,
  ViewChild,
  ElementRef,
  HostListener,
  ChangeDetectorRef,
  ChangeDetectionStrategy,
} from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import {
  FormBuilder,
  FormGroup,
  Validators,
  ReactiveFormsModule,
  FormsModule,
} from '@angular/forms';
import { ServiceIExpense as IExpense, ExpenseService } from '../../services/expense';
import { DEFAULT_WALLET_ID, WalletService } from '../../services/wallet.service';
import { WalletPickerComponent } from '../common/wallet-picker/wallet-picker.component';
import { RepeatPickerComponent, RepeatSettings } from '../common/repeat-picker/repeat-picker.component';
import { AmountInputComponent } from '../common/amount-input/amount-input.component';
import { RecurringService } from '../../services/recurring.service';
import { ServiceIVoucher, VoucherImageRef, VoucherService } from '../../services/voucher';
import { ServiceICategory, CategoryService } from '../../services/category';
import flatpickr from 'flatpickr';
import type { Instance as FlatpickrInstance } from 'flatpickr/dist/types/instance';
import { Burmese } from 'flatpickr/dist/l10n/my';
import { FlatpickrMonthMenu, installFlatpickrMonthMenu } from '../../utils/flatpickr-month-menu';
import {
  Observable,
  BehaviorSubject,
  combineLatest,
  map,
  switchMap,
  firstValueFrom,
  Subject,
  takeUntil,
  shareReplay,
  debounceTime,
  distinctUntilChanged,
  filter,
} from 'rxjs';
import { FrequentEntry, buildFrequentEntries, buildNameCategoryMap, buildTopCategories } from '../../utils/frequent-entries';
import { Camera } from '@capacitor/camera';
import { Capacitor } from '@capacitor/core';
import { TranslateService, TranslateModule } from '@ngx-translate/core';
import Swal from 'sweetalert2';
import { createAppToast } from '../../services/toast';

import {
  LucideAngularModule,
  Plus, ChevronRight, Pencil, Trash2, Save, X, RotateCcw, Info, Wallet, ListChecks,
  Coins, ChevronDown, ChevronUp, Calendar, CalendarDays, RotateCw, Receipt,
  Image, Images, Eye, Camera as LucideCamera, Zap, List, Archive,
  Search, Check, LayoutGrid, Ban,
} from 'lucide-angular';

import { CategoryModalComponent } from '../common/category-modal/category-modal';
import { LightboxComponent } from '../common/lightbox/lightbox.component';
import { getIconData, getIconHue } from '../../utils/category-icons';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AuthService } from '../../services/auth';
import {
  UserProfile,
  canManageSharedSpace,
  getCurrentSpaceRole,
  isPersonalContext,
} from '../../services/user-data';
import { BURMESE_MONTH_ABBREVIATIONS, BURMESE_MONTH_FULL_NAMES } from '../../core/constants/app.constants';
import { DateRangeInputComponent } from '../common/date-range-input/date-range-input.component';
import { FormatService } from '../../services/format.service';
import { CurrentSpaceTitleComponent } from '../common/current-space-title/current-space-title.component';
import { UserAvatarComponent } from '../common/user-avatar/user-avatar.component';
import { MobileFullscreenOverlayComponent } from '../common/mobile-fullscreen-overlay/mobile-fullscreen-overlay.component';
import { AutoGrowDirective } from '../../directives/auto-grow.directive';

import { ImgFallbackDirective } from '../../directives/img-fallback.directive';
import { SwipeToCloseDirective } from '../../directives/swipe-to-close.directive';
import { AvatarTipComponent } from '../common/avatar-tip/avatar-tip.component';
import { personIconSvg } from '../common/user-avatar/person-icon';
import { DateRange, getCustomBudgetPeriodRange, getDefaultCustomDateRange } from '../../services/date-filter.service';
// Matches the existing `min-width: 992px` breakpoint in expense.css that
// switches from the mobile FAB to the desktop toolbar "Add Expense" button.
const DESKTOP_BREAKPOINT = 992;

const Toast = createAppToast();

interface ExpenseDateGroup {
  date: string;
  expenses: IExpense[];
  totalsByCurrency: { [key: string]: number };
  count: number;
}


/** Category tiles in the expense form, next to the "All" tile (two rows of four). */
const QUICK_CATEGORY_TILES = 7;
import { StreakService } from '../../services/streak.service';
import { localDateKey } from '../../services/debt.service';
@Component({
  selector: 'app-expense',
  standalone: true,
  imports: [BrandLoaderComponent, AvatarTipComponent, SwipeToCloseDirective, ImgFallbackDirective, 
    CommonModule,
    AutoGrowDirective,
    ReactiveFormsModule,
    FormsModule,
    LucideAngularModule,
    CategoryModalComponent,
    LightboxComponent,
    WalletPickerComponent,
    RepeatPickerComponent,
    AmountInputComponent,
    TranslateModule,
    CurrentSpaceTitleComponent,
    UserAvatarComponent,
    DateRangeInputComponent,
    MobileFullscreenOverlayComponent,
    RouterLink,
  ],
  providers: [DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './expense.html',
  styleUrls: ['./expense.css'],
})
export class Expense implements OnInit, OnDestroy {
  readonly toneIncome = TONES.income;
  @ViewChild(CategoryModalComponent) categoryModal!: CategoryModalComponent;
  @ViewChild(LightboxComponent) lightbox!: LightboxComponent;
  @ViewChild('galleryFileInput') galleryFileInput!: ElementRef<HTMLInputElement>;
  @ViewChild('voucherTitleInput') voucherTitleInput!: ElementRef<HTMLInputElement>;

  newExpenseForm: FormGroup;
  voucherForm: FormGroup;

  expenses$!: Observable<IExpense[]>;
  vouchers$!: Observable<ServiceIVoucher[]>;
  categories$!: Observable<ServiceICategory[]>;
  categoryList: ServiceICategory[] = [];
  getIconForCategory(categoryName: string) {
    return getIconData(this.categoryList.find(c => c.name === categoryName)?.icon);
  }

  getIconUrlForCategory(categoryName: string): string | null {
    return this.categoryList.find(c => c.name === categoryName)?.iconUrl ?? null;
  }

  private refreshExpenses$ = new BehaviorSubject<void>(undefined);
  private refreshVouchers$ = new BehaviorSubject<void>(undefined);
  public _selectedDate$ = new BehaviorSubject<string>('');
  private _activeCurrencyFilter$ = new BehaviorSubject<string | null>(null);
  private _activeCategoryFilter$ = new BehaviorSubject<string | null>(null);

  private authService = inject(AuthService);
  private cdr = inject(ChangeDetectorRef);
  public formatService = inject(FormatService);
  private destroy$ = new Subject<void>();

  displayedExpenses$!: Observable<IExpense[]>;
  displayedVouchers$!: Observable<ServiceIVoucher[]>;
  groupedExpenses$!: Observable<ExpenseDateGroup[]>;
  totalExpensesByCurrency$!: Observable<{ [key: string]: number }>;

  expenseService = inject(ExpenseService);
  voucherService = inject(VoucherService);
  categoryService = inject(CategoryService);
  datePipe = inject(DatePipe);
  translate = inject(TranslateService);

  public userRole: string | null = null;
  // Gates the desktop-only toolbar "Add Expense" button — kept out of the
  // DOM entirely on mobile (not just CSS-hidden) so it can't add stray
  // space above the filter bar; the mobile FAB covers the same action there.
  isDesktopView = typeof window !== 'undefined' ? window.innerWidth >= DESKTOP_BREAKPOINT : false;
  isSaving = false;
  isAddModalOpen = false;
  private addModalHistoryActive = false;
  addModalTab: 'expense' | 'voucher' = 'expense';
  // Non-null while the add modal is editing an existing record instead.
  editingExpense: IExpense | null = null;
  /** Saved voucher being edited in the voucher tab of the add modal. */
  editingVoucher: ServiceIVoucher | null = null;
  /** Already-uploaded images of `editingVoucher` that are still kept. */
  editVoucherExistingImages: VoucherImageRef[] = [];
  isVoucherSaving = false;
  isSavedVoucherListOpen = false;
  isQuickMode = true;
  selectedVoucherFiles: File[] = [];
  voucherPreviewUrls: string[] = [];
  readonly MAX_VOUCHER_IMAGES = 10;
  private activeSpaceModeKey: string | null = null;
  get canManageExpenseRecords(): boolean { return canManageSharedSpace(this.userProfile); }
  get isPersonalExpenseSpace(): boolean { return isPersonalContext(this.userProfile); }

  // ── Date picker bounds for expense / voucher forms ──
  readonly expenseDateMax: string = (() => {
    const t = new Date();
    return `${t.getFullYear()}-${String(t.getMonth()+1).padStart(2,'0')}-${String(t.getDate()).padStart(2,'0')}`;
  })();
  readonly expenseDateMin: string = (() => {
    const t = new Date(); t.setFullYear(t.getFullYear() - 2);
    return `${t.getFullYear()}-${String(t.getMonth()+1).padStart(2,'0')}-${String(t.getDate()).padStart(2,'0')}`;
  })();

  // ── Date filter mode ──────────────────────────────
  public dateFilterMode: 'today' | 'week' | 'month' | 'custom' = 'today';
  public customStartDate: string = '';
  public customEndDate: string = '';
  @ViewChild('filterDateRangeInput') private filterDateRangeInput?: DateRangeInputComponent;
  isChoosingDateRange = false;
  private dateRangePicked = false;
  private applyDefaultRangeOnDismiss = false;
  public showCustomDatePicker = false;
  // ──────────────────────────────────────────────────
  objectKeys = Object.keys;

  // Live quantity × price total shown under the full-mode price field —
  // matches the totalCost that onSubmit will actually save.
  get fullFormTotal(): number | null {
    const quantity = Number(this.newExpenseForm?.get('quantity')?.value);
    const price = Number(this.newExpenseForm?.get('price')?.value);
    if (!(quantity > 0) || !(price > 0)) {
      return null;
    }
    return Math.round(quantity * price * 100) / 100;
  }


  // Icons
  readonly iconPlus = Plus;
  readonly iconLayoutGrid = LayoutGrid;
  readonly iconBan = Ban;
  readonly iconPencil = Pencil;
  readonly iconChevronRight = ChevronRight;
  readonly iconTrash2 = Trash2;
  readonly iconSave = Save;
  readonly iconX = X;
  readonly iconRotateCcw = RotateCcw;
  readonly iconCalendar = Calendar;
  readonly iconCalendarDays = CalendarDays;
  readonly iconInfo = Info;
  readonly iconWallet = Wallet;
  readonly iconListChecks = ListChecks;
  readonly iconCoins = Coins;
  readonly iconChevronDown = ChevronDown;
  readonly iconChevronUp = ChevronUp;
  readonly iconRotateCw = RotateCw;
  readonly iconPen = Pencil;
  readonly iconReceipt = Receipt;
  readonly iconImage = Image;
  readonly iconImages = Images;
  readonly iconEye = Eye;
  readonly iconCamera = LucideCamera;
  readonly iconZap = Zap;
  readonly iconList = List;
  readonly iconArchive = Archive;
  readonly iconSearch = Search;
  readonly iconCheck = Check;


  userProfile: UserProfile | null = null;

  router = inject(Router);
  route = inject(ActivatedRoute);
  private walletService = inject(WalletService);
  private recurringService = inject(RecurringService);
  private streakService = inject(StreakService);
  /** Today already has a record (or is marked "nothing spent"); null until known or outside a personal space. */
  private loggedToday: boolean | null = null;
  isMarkingNoSpend = false;
  /** "Repeat" choice for a new personal expense; null = once. */
  repeatSettings: RepeatSettings | null = null;
  /** "Tea · 1,500" shortcuts from the last 60 days (personal quick form). */
  frequentEntries: FrequentEntry[] = [];
  /** Item name → the category last used with it, to pre-select the category. */
  private nameCategoryMap = new Map<string, string>();
  private readonly categoryNames$ = new BehaviorSubject<Set<string>>(new Set());
  /** The category was filled from the item name (not picked), so a new name may replace it. */
  private categoryAutoFilled = false;
  /** Most used categories first (last 90 days), for the form's category tiles. */
  private topCategories: string[] = [];
  private quickCategoriesCache: { key: string; list: string[] } = { key: '', list: [] };

  constructor(private fb: FormBuilder) {
    const todayFormatted = new DatePipe('en').transform(new Date(), 'yyyy-MM-dd') || '';

    this.newExpenseForm = this.fb.group({
      date: [todayFormatted, Validators.required],
      category: ['', Validators.required],
      itemName: ['', Validators.maxLength(100)],
      quantity: [1, [Validators.required, Validators.min(0.01), Validators.max(99999)]],
      unit: ['', Validators.maxLength(20)],
      price: ['', [Validators.required, Validators.min(0.01), Validators.max(999999999)]],
      // Personal space only; the picker stays hidden until a second wallet exists.
      walletId: [DEFAULT_WALLET_ID],
    });

    this.voucherForm = this.fb.group({
      date: [todayFormatted, Validators.required],
      title: ['', [Validators.maxLength(50)]],
      category: [''],
      note: ['', [Validators.maxLength(250)]],
      imageFile: ['', Validators.required],
    });

    const storedLang = localStorage.getItem('selectedLanguage');
    this.translate.use(storedLang || this.translate.getBrowserLang() || 'en');
  }

  ngOnInit(): void {
    this.loadExpenses();
    this.loadVouchers();
    this.watchFasterEntry();
    this.streakService.streak$.pipe(takeUntil(this.destroy$)).subscribe(streak => {
      this.loggedToday = streak ? streak.loggedToday : null;
      this.cdr.markForCheck();
    });
    this.watchQuickAddLink();
    this.route.paramMap.pipe(takeUntil(this.destroy$)).subscribe(params => {
      const date = params.get('date');
      const todayStr = this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '';

      if (date) {
        if (date === todayStr) {
          this.dateFilterMode = 'today';
          this.showCustomDatePicker = false;
          this.customStartDate = '';
          this.customEndDate = '';
        } else {
          this.dateFilterMode = 'custom';
          this.showCustomDatePicker = true;
          this.customStartDate = date;
          this.customEndDate = date;
        }
        this._selectedDate$.next(date);
      } else {
        this.dateFilterMode = 'today';
        this.showCustomDatePicker = false;
        this.customStartDate = '';
        this.customEndDate = '';
        this._selectedDate$.next(todayStr);
      }
      this.refreshExpenses$.next();
      this.refreshVouchers$.next();
      this.cdr.markForCheck();
    });

    this.authService.userProfile$.pipe(takeUntil(this.destroy$)).subscribe(profile => {
      this.userProfile = profile;
      this.userRole = getCurrentSpaceRole(profile);
      const spaceModeKey = this.getSpaceModeKey(profile);
      if (spaceModeKey !== this.activeSpaceModeKey) {
        const isActualSpaceSwitch = this.activeSpaceModeKey !== null;
        this.activeSpaceModeKey = spaceModeKey;
        this.setQuickMode(isPersonalContext(profile));
        this._activeCurrencyFilter$.next(null);
        this._activeCategoryFilter$.next(null);
        this.clearAllVoucherFiles();
        this.closeAddModal();
        if (isActualSpaceSwitch) {
          this.dateFilterMode = 'today';
          this.showCustomDatePicker = false;
          this.customStartDate = '';
          this.customEndDate = '';
        }
        this.refreshExpenses$.next();
        this.refreshVouchers$.next();
      }
      this.cdr.markForCheck();
    });
    this.loadCategories();
  }

  ngOnDestroy(): void {
    if (this.datePickerAdjustmentNoticeTimer) clearTimeout(this.datePickerAdjustmentNoticeTimer);
    this.destroy$.next();
    this.destroy$.complete();
    this.clearAllVoucherFiles();
    this.destroyDatePickerFlatpickr();
    document.body.classList.remove('exp-add-modal-open');
  }

  openAddModal(tab: 'expense' | 'voucher' = 'expense'): void {
    this.addModalTab = tab;
    // A new expense starts on the wallet used last; an edit keeps its own.
    if (!this.editingExpense) {
      this.newExpenseForm.patchValue({ walletId: this.walletService.getLastWalletId(this.userProfile?.uid) });
    }
    this.isAddModalOpen = true;
    this.addModalHistoryActive = true;
    history.pushState(null, '');
    this.isCategoryPickerOpen = false;
    this.closeDatePicker();
    document.body.classList.add('exp-add-modal-open');
  }

  closeAddModal(): void {
    const shouldPopHistory = this.addModalHistoryActive;
    this.addModalHistoryActive = false;
    this.isAddModalOpen = false;
    this.isCategoryPickerOpen = false;
    this.closeDatePicker();
    document.body.classList.remove('exp-add-modal-open');
    // Always reset — whether closing out of edit mode or just abandoning an
    // in-progress add — so leftover values and touched/invalid validation
    // state never carry over into the next time the modal opens.
    this.editingExpense = null;
    this.resetNewExpenseForm();
    // Also an abandoned new voucher (title, photos), not only an edit.
    this.resetVoucherEditState();
    if (shouldPopHistory) history.back();
  }

  @HostListener('window:popstate')
  onPopState(): void {
    if (this.isDatePickerOpen) {
      this.closeDatePicker();
      history.pushState(null, '');
    } else if (this.isCategoryPickerOpen) {
      this.closeCategoryPicker();
      history.pushState(null, '');
    } else if (this.isAddModalOpen) {
      this.addModalHistoryActive = false;
      this.closeAddModal();
    }
  }

  /**
   * ?add=<n> (the home-screen widget, via QuickAddLinkService) opens the add
   * form. Waits for the profile: its first emission resets the page and
   * would close a form opened earlier.
   */
  private watchQuickAddLink(): void {
    combineLatest([
      this.route.queryParamMap.pipe(map(p => p.get('add'))),
      this.authService.userProfile$.pipe(filter(profile => !!profile)),
    ]).pipe(
      map(([add]) => add),
      filter((add): add is string => !!add),
      distinctUntilChanged(),
      takeUntil(this.destroy$),
    ).subscribe(() => {
      // Drop the param first (replaceUrl), so the form's own history entry
      // sits on top of a clean URL and Back closes just the form.
      void this.router.navigate([], { relativeTo: this.route, queryParams: { add: null }, queryParamsHandling: 'merge', replaceUrl: true })
        .then(() => {
          if (!this.isAddModalOpen) this.openAddModal('expense');
          this.cdr.markForCheck();
        });
    });
  }

  // ── Faster entry (personal quick form) ──

  private watchFasterEntry(): void {
    combineLatest([this.expenses$, this.categoryNames$]).pipe(takeUntil(this.destroy$)).subscribe(([expenses, names]) => {
      const personal = this.isPersonalExpenseSpace;
      this.frequentEntries = personal ? buildFrequentEntries(expenses, names) : [];
      this.nameCategoryMap = personal ? buildNameCategoryMap(expenses, names) : new Map();
      this.topCategories = buildTopCategories(expenses, [...names], QUICK_CATEGORY_TILES);
      this.cdr.markForCheck();
    });
    // Typing a name used before picks its category, unless the user chose one.
    this.newExpenseForm.get('itemName')!.valueChanges.pipe(
      debounceTime(250),
      map(v => String(v || '').trim().toLowerCase()),
      distinctUntilChanged(),
      takeUntil(this.destroy$),
    ).subscribe(name => {
      if (this.editingExpense || !this.isPersonalExpenseSpace) return;
      const categoryCtrl = this.newExpenseForm.get('category')!;
      if (categoryCtrl.value && !this.categoryAutoFilled) return;
      const category = this.nameCategoryMap.get(name);
      if (category && category !== categoryCtrl.value) {
        categoryCtrl.setValue(category);
        this.categoryAutoFilled = true;
        this.cdr.markForCheck();
      }
    });
    // A category the user picks themselves is never replaced.
    this.newExpenseForm.get('category')!.valueChanges.pipe(takeUntil(this.destroy$)).subscribe(() => {
      if (!this.applyingSuggestion) this.categoryAutoFilled = false;
    });
  }

  private applyingSuggestion = false;

  /** Fills amount, category and name from a shortcut; Save is still one tap away. */
  useFrequentEntry(entry: FrequentEntry): void {
    this.applyingSuggestion = true;
    this.newExpenseForm.patchValue({ category: entry.category, itemName: entry.itemName, quantity: 1, price: entry.amount });
    this.applyingSuggestion = false;
    this.categoryAutoFilled = false;
    this.cdr.markForCheck();
  }

  /**
   * "Nothing spent today": for a new personal expense dated today, while today
   * has no record. A day without spending then still keeps the streak and
   * stops the evening reminder.
   */
  get showNoSpend(): boolean {
    return this.isPersonalExpenseSpace && !this.editingExpense && this.loggedToday === false
      && this.newExpenseForm.get('date')?.value === localDateKey();
  }

  async markNoSpendToday(): Promise<void> {
    if (this.isMarkingNoSpend) return;
    this.isMarkingNoSpend = true;
    this.cdr.markForCheck();
    try {
      await this.streakService.markNoSpend();
      this.closeAddModal();
      Toast.fire({ icon: 'success', title: this.translate.instant('NO_SPEND_SAVED') });
    } catch {
      Toast.fire({ icon: 'error', title: this.translate.instant('DATA_SAVE_ERROR') });
    } finally {
      this.isMarkingNoSpend = false;
      this.cdr.markForCheck();
    }
  }

  frequentLabel(entry: FrequentEntry): string {
    return entry.itemName || entry.category;
  }

  private resetNewExpenseForm(): void {
    const today = this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '';
    this.newExpenseForm.reset({
      date: today, category: '', itemName: '', quantity: 1, unit: '', price: '', walletId: DEFAULT_WALLET_ID
    });
    this.repeatSettings = null;
    this.categoryAutoFilled = false;
  }

  setAddModalTab(tab: 'expense' | 'voucher'): void {
    this.addModalTab = tab;
  }

  // ── Category picker (drill-down within the Add-Expense/Voucher modal) ──
  // Not using app-custom-select's own bottom-sheet here: that component
  // manages its own history-based close on mobile, and nesting it inside
  // this modal left the picker/backdrop stuck open after selecting an item.
  // A picker that simply swaps this modal's own content sidesteps that
  // entirely — there's only ever one sheet/backdrop on screen.
  isCategoryPickerOpen = false;
  categoryPickerTarget: 'expense' | 'voucher' = 'expense';
  categoryPickerSearch = '';
  categoryPickerMenuTop = 0;
  categoryPickerMenuLeft = 0;
  categoryPickerMenuWidth = 0;

  /**
   * The form's category tiles: seven, most used first, plus the "All" tile
   * (4 × 2). A category picked from "All" takes the last tile, so the choice
   * always shows.
   */
  get quickCategories(): string[] {
    const selected = String(this.newExpenseForm.get('category')?.value || '');
    const key = selected + '\u0000' + this.topCategories.join('\u0000');
    if (this.quickCategoriesCache.key !== key) {
      let list = this.topCategories;
      if (selected && !list.includes(selected)) {
        list = [...list.slice(0, QUICK_CATEGORY_TILES - 1), selected];
      }
      this.quickCategoriesCache = { key, list };
    }
    return this.quickCategoriesCache.list;
  }

  pickQuickCategory(name: string): void {
    const ctrl = this.newExpenseForm.get('category')!;
    ctrl.setValue(name);
    ctrl.markAsTouched();
    this.closeCategoryPicker();
  }

  trackByName(_index: number, name: string): string {
    return name;
  }

  openCategoryPicker(target: 'expense' | 'voucher', event?: MouseEvent): void {
    event?.stopPropagation();
    if (this.isCategoryPickerOpen && this.categoryPickerTarget === target) {
      this.closeCategoryPicker();
      return;
    }
    this.positionCategoryPicker(event);
    this.categoryPickerTarget = target;
    this.categoryPickerSearch = '';
    this.isCategoryPickerOpen = true;
    this.closeDatePicker();
  }

  closeCategoryPicker(): void {
    this.isCategoryPickerOpen = false;
  }

  /** Keep the desktop menu attached to its trigger even when validation
   * messages or the quick/full form layout change the trigger's position. */
  private positionCategoryPicker(event?: MouseEvent): void {
    const button = event?.currentTarget as HTMLElement | null;
    // From a category tile's "All": open under the whole tile grid.
    const trigger = (button?.closest('.exp-cat-grid') as HTMLElement | null) ?? button;
    const dialog = document.querySelector('.exp-add-modal-sheet') as HTMLElement | null;
    if (!trigger || !dialog || window.innerWidth < 992) return;

    const triggerRect = trigger.getBoundingClientRect();
    const dialogRect = dialog.getBoundingClientRect();
    this.categoryPickerMenuTop = triggerRect.bottom - dialogRect.top + 4;
    this.categoryPickerMenuLeft = triggerRect.left - dialogRect.left;
    this.categoryPickerMenuWidth = triggerRect.width;
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (window.innerWidth < 992 || !this.isCategoryPickerOpen) return;
    const target = event.target as Element | null;
    if (!target?.closest('.exp-category-bottom-sheet, .exp-cat-select-trigger, .exp-cat-grid')) {
      this.closeCategoryPicker();
    }
  }

  selectCategory(name: string): void {
    const form = this.categoryPickerTarget === 'voucher' ? this.voucherForm : this.newExpenseForm;
    form.get('category')?.setValue(name);
    form.get('category')?.markAsTouched();
    this.closeCategoryPicker();
  }

  get filteredPickerCategories(): ServiceICategory[] {
    const q = this.categoryPickerSearch.trim().toLowerCase();
    if (!q) return this.categoryList;
    return this.categoryList.filter(c => c.name.toLowerCase().includes(q));
  }

  // ── Date picker (drill-down within the Add-Expense/Voucher modal) ──
  // Same reasoning as the category picker above: app-date-input's own
  // sheet manages its close state via history.back()/popstate, and that
  // round trip wasn't reliably resolving once nested inside this modal —
  // isOpen got stuck true, leaving the backdrop stuck on screen with
  // nothing closing it. This uses flatpickr directly (same library, same
  // global flatpickr theme in styles.css) with no separate backdrop/sheet
  // and no history manipulation of its own.
  isDatePickerOpen = false;
  datePickerAdjustmentNotice = false;
  private datePickerAdjustmentNoticeTimer: number | null = null;
  datePickerTarget: 'expense' | 'voucher' = 'expense';
  private datePickerFp: FlatpickrInstance | null = null;
  private datePickerMonthMenu: FlatpickrMonthMenu | null = null;

  openDatePicker(target: 'expense' | 'voucher'): void {
    this.datePickerTarget = target;
    this.isCategoryPickerOpen = false;
    this.isDatePickerOpen = true;
    setTimeout(() => this.initDatePickerFlatpickr(), 0);
  }

  closeDatePicker(): void {
    this.isDatePickerOpen = false;
    this.destroyDatePickerFlatpickr();
  }

  private initDatePickerFlatpickr(): void {
    this.destroyDatePickerFlatpickr();
    const container = document.getElementById('exp-date-picker-container');
    if (!container) return;

    const hiddenInput = document.createElement('input');
    hiddenInput.type = 'text';
    hiddenInput.style.display = 'none';
    container.appendChild(hiddenInput);

    const form = this.datePickerTarget === 'voucher' ? this.voucherForm : this.newExpenseForm;
    const currentValue = form.get('date')?.value;
    const lang = this.translate.currentLang || this.translate.getDefaultLang();
    const isMy = lang === 'my';
    const myDigits = '၀၁၂၃၄၅၆၇၈၉';

    this.datePickerFp = flatpickr(hiddenInput, {
      inline: true,
      defaultDate: currentValue || undefined,
      minDate: this.expenseDateMin || undefined,
      maxDate: this.expenseDateMax || undefined,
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
        form.get('date')?.setValue(str);
        this.closeDatePicker();
        // flatpickr's day click is a native DOM event, not an Angular
        // (click) binding — under OnPush that doesn't automatically mark
        // this component dirty, so closeDatePicker()'s isDatePickerOpen
        // flip was never reflected in the view (stuck on an empty picker
        // body). Force it explicitly.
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

  toggleQuickMode(): void {
    this.setQuickMode(!this.isQuickMode);
  }

  private getSpaceModeKey(profile: UserProfile | null): string {
    if (!profile) {
      return 'none';
    }

    const type = profile.currentSpaceType || profile.accountType || 'personal';
    const id = profile.currentSpaceId || profile.groupId || profile.personalSpaceId || profile.uid;
    return `${type}:${id}`;
  }

  private setQuickMode(isQuickMode: boolean): void {
    this.isQuickMode = isQuickMode;
    // Item name is optional in both quick and full mode — a blank name
    // falls back to the category name on submit (see onSubmitNewExpense).
    const itemNameCtrl = this.newExpenseForm.get('itemName');
    itemNameCtrl?.clearValidators();
    itemNameCtrl?.setValidators(Validators.maxLength(100));
    itemNameCtrl?.updateValueAndValidity();
    if (this.isQuickMode) {
      this.newExpenseForm.patchValue({ quantity: 1, unit: '' });
    }
    // This method is also called from the mobile mode toggle. Mark explicitly
    // so the alternate form is rendered immediately under OnPush detection.
    this.cdr.markForCheck();
  }

  loadExpenses(): void {
    this.expenses$ = this.refreshExpenses$.pipe(
      switchMap(() => this.expenseService.getExpenses()),
      // Shared: the list and the faster-entry shortcuts read the same data.
      shareReplay({ bufferSize: 1, refCount: true }),
    );

    this.displayedExpenses$ = combineLatest([
      this.expenses$,
      this._selectedDate$,
      this._activeCurrencyFilter$,
      this._activeCategoryFilter$,
      this.authService.userProfile$,
    ]).pipe(
      map(([expenses, _selectedDate, _activeCurrency, activeCategory, profile]) => {
        const profileCurrency = profile?.currency;
        let filtered = this.filterByDateMode(expenses);
        if (profileCurrency) filtered = filtered.filter(e => e.currency === profileCurrency);
        if (activeCategory) filtered = filtered.filter(e => e.category === activeCategory);
        return filtered.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
      })
    );

    this.totalExpensesByCurrency$ = this.displayedExpenses$.pipe(
      map(expenses =>
        expenses.reduce((acc, e) => {
          if (!e.currency) return acc;
          acc[e.currency] = (acc[e.currency] || 0) + e.totalCost;
          return acc;
        }, {} as { [key: string]: number })
      )
    );

    this.groupedExpenses$ = this.displayedExpenses$.pipe(
      map(expenses => this.groupExpensesByDate(expenses))
    );
  }

  loadVouchers(): void {
    // Every date-filter change fires refreshVouchers$, so the range is read
    // fresh here and only that slice is fetched from the server.
    this.vouchers$ = this.refreshVouchers$.pipe(
      switchMap(() => this.voucherService.getVouchers(this.getDateModeRange()))
    );

    this.displayedVouchers$ = combineLatest([
      this.vouchers$,
      this._selectedDate$,
    ]).pipe(
      map(([vouchers]) =>
        this.filterByDateMode(vouchers)
          .sort((a, b) => {
            const bTime = new Date(b.date || b.createdAt || '').getTime();
            const aTime = new Date(a.date || a.createdAt || '').getTime();
            return (Number.isFinite(bTime) ? bTime : 0) - (Number.isFinite(aTime) ? aTime : 0);
          })
      )
    );
  }

  private groupExpensesByDate(expenses: IExpense[]): ExpenseDateGroup[] {
    const groups = new Map<string, ExpenseDateGroup>();

    expenses.forEach(expense => {
      const date = expense.date || '';
      if (!groups.has(date)) {
        groups.set(date, { date, expenses: [], totalsByCurrency: {}, count: 0 });
      }
      const group = groups.get(date)!;
      group.expenses.push(expense);
      group.count += 1;
      if (expense.currency) {
        group.totalsByCurrency[expense.currency] =
          (group.totalsByCurrency[expense.currency] || 0) + expense.totalCost;
      }
    });

    return [...groups.values()].sort((a, b) => b.date.localeCompare(a.date));
  }

  onDateChange(date: string): void {
    this._selectedDate$.next(date);
    this.resetActiveFilters();
  }

  loadCategories(): void {
    this.categories$ = this.categoryService.getCategories();
    this.categories$.pipe(takeUntil(this.destroy$)).subscribe(cats => {
      this.categoryList = cats;
      this.categoryNames$.next(new Set(cats.map(c => c.name)));
      this.cdr.markForCheck();
    });
  }

  openCategoryModal(): void {
    this.categoryModal.open();
  }

  /** A category added from the form is the one the user wants: select it. */
  onCategoryAdded(name: string): void {
    this.loadCategories();
    if (!name || !this.isAddModalOpen) return;
    const form = this.isCategoryPickerOpen && this.categoryPickerTarget === 'voucher' ? this.voucherForm : this.newExpenseForm;
    form.get('category')?.setValue(name);
    form.get('category')?.markAsTouched();
    this.closeCategoryPicker();
    this.cdr.markForCheck();
  }

  trackByIndex(index: number): number {
    return index;
  }

  trackByCategoryId(index: number, category: ServiceICategory): string {
    return category.id ?? category.name;
  }

  trackByKey(index: number, item: { key: string }): string {
    return item.key;
  }

  trackByVoucherId(index: number, voucher: ServiceIVoucher): string {
    return voucher.id ?? String(index);
  }

  trackByGroupDate(index: number, group: ExpenseDateGroup): string {
    return group.date;
  }

  trackByExpenseId(index: number, expense: IExpense): string {
    return expense.id ?? String(index);
  }

  /**
   * The personal form's amount is the total. A record saved earlier as
   * quantity × price keeps its quantity and unit; its unit price is kept as
   * it was when the total didn't change, so an untouched edit stays unchanged.
   */
  private personalLine(total: number, quantity: number, unit: string) {
    if (quantity === 1) return { quantity: 1, unit, price: total, totalCost: total };
    const old = this.editingExpense;
    const unchanged = !!old && (Number(old.totalCost) || quantity * (Number(old.price) || 0)) === total;
    return {
      quantity,
      unit,
      price: unchanged ? Number(old!.price) : Math.round((total / quantity) * 10000) / 10000,
      totalCost: unchanged ? Number(old!.totalCost) || total : total,
    };
  }

  async onSubmitNewExpense(): Promise<void> {
    this.newExpenseForm.markAllAsTouched();
    if (this.newExpenseForm.invalid) {
      Toast.fire({ icon: 'error', title: this.translate.instant('ERROR_FILL_ALL_FIELDS') });
      return;
    }

    this.isSaving = true;
    this.cdr.markForCheck();
    const fv = this.newExpenseForm.value;
    if (!fv.itemName) {
      fv.itemName = fv.category || '-';
    }
    const line = this.isPersonalExpenseSpace
      ? this.personalLine(Number(fv.price) || 0, Number(fv.quantity) || 1, fv.unit || '')
      : { quantity: fv.quantity, unit: fv.unit, price: fv.price, totalCost: fv.quantity * fv.price };

    try {
      if (this.editingExpense) {
        const updated: any = {
          date: fv.date,
          category: fv.category,
          itemName: fv.itemName,
          ...line,
          // Only when changed: an old record has no walletId, and sending
          // 'cash' for it would turn an untouched edit into a real one.
          ...(this.isPersonalExpenseSpace && (fv.walletId || DEFAULT_WALLET_ID) !== (this.editingExpense.walletId || DEFAULT_WALLET_ID)
            ? { walletId: fv.walletId || DEFAULT_WALLET_ID } : {}),
          updatedAt: new Date().toISOString(),
          updatedByName: this.userProfile?.displayName,
          editedDevice: 'Web Browser',
        };
        const result = await this.expenseService.updateExpense(this.editingExpense.id!, updated);
        // Saved without changing anything: say so instead of "updated".
        Toast.fire(result === 'unchanged' ? { icon: 'info', title: this.translate.instant('NO_CHANGES_MADE') } : { icon: 'success', title: this.translate.instant('EXPENSE_SUCCESS_UPDATED') });
        this.refreshExpenses$.next();
        this.closeAddModal(); // also clears editingExpense + resets the form
        return;
      }

      const newExpense: Omit<IExpense, 'id'> = {
        date: fv.date,
        category: fv.category,
        itemName: fv.itemName,
        ...line,
        currency: this.userProfile?.currency || 'MMK',
        ...(this.isPersonalExpenseSpace ? { walletId: fv.walletId || DEFAULT_WALLET_ID } : {}),
      };
      await this.expenseService.addExpense(newExpense as any);
      if (this.isPersonalExpenseSpace) this.walletService.rememberWallet(this.userProfile?.uid, fv.walletId);
      if (this.isPersonalExpenseSpace && this.repeatSettings) {
        try {
          // The entry just saved is the first occurrence; the rule starts after it.
          await this.recurringService.createRule({
            kind: 'expense',
            title: fv.itemName,
            category: fv.category,
            quantity: Number(line.quantity) || 1,
            unit: line.unit || '',
            amount: line.totalCost,
            walletId: fv.walletId || DEFAULT_WALLET_ID,
            frequency: this.repeatSettings.frequency,
            mode: this.repeatSettings.mode,
            startDate: fv.date,
          });
        } catch (error) {
          // The expense itself is saved; only the repeat failed.
          console.error('Recurring rule:', error);
          // Still close: saving again would add the expense twice.
          Toast.fire({ icon: 'error', title: this.translate.instant('RECURRING_ERROR_SAVE') });
          this.refreshExpenses$.next();
          this.closeAddModal();
          return;
        }
      }
      Toast.fire({ icon: 'success', title: this.translate.instant('EXPENSE_SUCCESS_ADDED') });
      this.newExpenseForm.reset({
        date: this.datePipe.transform(fv.date, 'yyyy-MM-dd') || '',
        category: '', itemName: '', quantity: 1, unit: '', price: '', walletId: DEFAULT_WALLET_ID
      });
      this.refreshExpenses$.next();
      this.closeAddModal();
    } catch (error: any) {
      const fallbackKey = this.editingExpense ? 'EXPENSE_ERROR_UPDATE' : 'EXPENSE_ERROR_ADD';
      Toast.fire({ icon: 'error', title: error.message || this.translate.instant(fallbackKey) });
    } finally {
      this.isSaving = false;
      this.cdr.markForCheck();
    }
  }

  onVoucherFilesSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const newFiles = Array.from(input.files || []);
    input.value = '';

    if (newFiles.length === 0) return;

    const remaining = this.MAX_VOUCHER_IMAGES - this.voucherImageCount;
    if (remaining <= 0) {
      Toast.fire({ icon: 'warning', title: this.translate.instant('VOUCHER_ERROR_MAX_IMAGES', { max: this.MAX_VOUCHER_IMAGES }) });
      return;
    }

    const maxFileSize = 8 * 1024 * 1024;
    let addedCount = 0;

    for (const file of newFiles.slice(0, remaining)) {
      if (!file.type.startsWith('image/')) {
        Toast.fire({ icon: 'error', title: this.translate.instant('VOUCHER_ERROR_FILE_TYPE') });
        continue;
      }
      if (file.size > maxFileSize) {
        Toast.fire({ icon: 'error', title: this.translate.instant('VOUCHER_ERROR_FILE_SIZE') });
        continue;
      }
      this.selectedVoucherFiles.push(file);
      this.voucherPreviewUrls.push(URL.createObjectURL(file));
      addedCount++;
    }

    if (addedCount > 0) {
      this.voucherForm.patchValue({ imageFile: 'set' });
      if (!this.voucherForm.get('title')?.value) {
        this.voucherForm.patchValue({ title: newFiles[0].name.replace(/\.[^/.]+$/, '') });
      }
    }

    this.voucherForm.get('imageFile')?.markAsTouched();
  }

  removeVoucherFile(index: number): void {
    URL.revokeObjectURL(this.voucherPreviewUrls[index]);
    this.selectedVoucherFiles.splice(index, 1);
    this.voucherPreviewUrls.splice(index, 1);
    this.voucherForm.patchValue({ imageFile: this.voucherImageCount > 0 ? 'set' : '' });
    this.voucherForm.get('imageFile')?.markAsTouched();
  }

  get voucherImageCount(): number {
    return this.editVoucherExistingImages.length + this.selectedVoucherFiles.length;
  }

  removeExistingVoucherImage(index: number): void {
    this.editVoucherExistingImages.splice(index, 1);
    this.voucherForm.patchValue({ imageFile: this.voucherImageCount > 0 ? 'set' : '' });
    this.voucherForm.get('imageFile')?.markAsTouched();
  }

  /** All images shown in the voucher form — kept uploads first, then new picks. */
  get voucherFormImageUrls(): string[] {
    return [...this.editVoucherExistingImages.map(img => img.url), ...this.voucherPreviewUrls];
  }

  startEditVoucher(voucher: ServiceIVoucher): void {
    if (!this.canEditVoucher(voucher)) return;
    this.clearAllVoucherFiles();
    this.editingVoucher = voucher;
    this.editVoucherExistingImages = this.voucherService.getVoucherImageRefs(voucher);
    this.voucherForm.reset({
      date: voucher.date,
      title: voucher.title || '',
      category: voucher.category || '',
      note: voucher.note || '',
      imageFile: this.editVoucherExistingImages.length > 0 ? 'set' : '',
    });
    this.openAddModal('voucher');
  }

  private resetVoucherEditState(): void {
    this.editingVoucher = null;
    this.editVoucherExistingImages = [];
    this.voucherPreviewUrls.forEach(url => URL.revokeObjectURL(url));
    this.selectedVoucherFiles = [];
    this.voucherPreviewUrls = [];
    this.voucherForm.reset({
      date: this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '',
      title: '',
      category: '',
      note: '',
      imageFile: '',
    });
  }

  clearAllVoucherFiles(): void {
    this.editVoucherExistingImages = [];
    this.voucherPreviewUrls.forEach(url => URL.revokeObjectURL(url));
    this.selectedVoucherFiles = [];
    this.voucherPreviewUrls = [];
    this.voucherForm.patchValue({ imageFile: '' });
    this.voucherForm.get('imageFile')?.markAsTouched();
  }

  async onSubmitVoucher(): Promise<void> {
    this.voucherForm.markAllAsTouched();
    if (this.voucherForm.invalid || this.voucherImageCount === 0) {
      Toast.fire({ icon: 'error', title: this.translate.instant('VOUCHER_ERROR_SELECT_IMAGE') });
      return;
    }

    this.isSaving = true;
    this.cdr.markForCheck();
    this.isVoucherSaving = true;
    const fv = this.voucherForm.value;

    if (this.editingVoucher) {
      try {
        const result = await this.voucherService.updateVoucher(this.editingVoucher, {
          date: fv.date,
          title: fv.title,
          category: fv.category,
          note: fv.note,
          keptImages: [...this.editVoucherExistingImages],
          newFiles: [...this.selectedVoucherFiles],
        });
        Toast.fire(result === 'unchanged' ? { icon: 'info', title: this.translate.instant('NO_CHANGES_MADE') } : { icon: 'success', title: this.translate.instant('VOUCHER_SUCCESS_UPDATED') });
        this.closeAddModal(); // also resets the voucher edit state
        this.refreshVouchers$.next();
      } catch (error: any) {
        Toast.fire({ icon: 'error', title: this.getVoucherErrorTitle(error, 'VOUCHER_ERROR_UPDATE') });
      } finally {
        this.isVoucherSaving = false;
        this.isSaving = false;
        this.cdr.markForCheck();
      }
      return;
    }

    try {
      await this.voucherService.addVoucher({
        date: fv.date,
        title: fv.title,
        category: fv.category,
        note: fv.note,
        files: [...this.selectedVoucherFiles],
      });
      Toast.fire({ icon: 'success', title: this.translate.instant('VOUCHER_SUCCESS_ADDED') });
      this.voucherForm.reset({
        date: this.datePipe.transform(fv.date, 'yyyy-MM-dd') || '',
        title: '',
        category: '',
        note: '',
        imageFile: '',
      });
      this.clearAllVoucherFiles();
      this.refreshVouchers$.next();
    } catch (error: any) {
      Toast.fire({ icon: 'error', title: this.getVoucherErrorTitle(error, 'VOUCHER_ERROR_ADD') });
    } finally {
      this.isVoucherSaving = false;
      this.isSaving = false;
      this.cdr.markForCheck();
    }
  }

  canDeleteVoucher(_voucher: ServiceIVoucher): boolean {
    return this.canManageExpenseRecords;
  }

  /** Any member may edit a voucher (like expenses); deleting stays owner/admin-only. */
  canEditVoucher(_voucher: ServiceIVoucher): boolean {
    return !!this.userProfile;
  }

  onDeleteVoucher(voucher: ServiceIVoucher): void {
    if (!this.canDeleteVoucher(voucher)) {
      return;
    }

    Swal.fire({
      title: this.translate.instant('CONFIRM_DELETE_TITLE'),
      text: this.translate.instant('VOUCHER_CONFIRM_DELETE'),
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: this.translate.instant('DELETE_BUTTON'),
      cancelButtonText: this.translate.instant('CANCEL_BUTTON'),
      reverseButtons: true
    }).then(async result => {
      if (result.isConfirmed) {
        this.isSaving = true;
        this.cdr.markForCheck();
        try {
          await this.voucherService.deleteVoucher(voucher);
          Toast.fire({ icon: 'success', title: this.translate.instant('VOUCHER_SUCCESS_DELETED') });
          this.refreshVouchers$.next();
        } catch (error: any) {
          Toast.fire({ icon: 'error', title: this.getVoucherErrorTitle(error, 'VOUCHER_ERROR_DELETE') });
        } finally {
          this.isSaving = false;
          this.cdr.markForCheck();
        }
      }
    });
  }

  formatFileSize(size?: number): string {
    if (!size) {
      return '';
    }

    if (size < 1024 * 1024) {
      return `${Math.max(1, Math.round(size / 1024))} KB`;
    }

    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  }

  openLightbox(images: string[], idx = 0): void {
    this.lightbox.show(images, idx);
  }

  getVoucherImages(voucher: ServiceIVoucher): string[] {
    if (voucher.imageUrls?.length) return voucher.imageUrls;
    if (voucher.imageUrl) return [voucher.imageUrl];
    return [];
  }

  private getVoucherErrorTitle(error: any, fallbackKey: string): string {
    const message = typeof error?.message === 'string' ? error.message : '';
    if (message.startsWith('VOUCHER_')) {
      return this.translate.instant(message);
    }

    return message || this.translate.instant(fallbackKey);
  }

  resetActiveFilters(): void {
    this._activeCurrencyFilter$.next(null);
    this._activeCategoryFilter$.next(null);
  }

  getDateFilterIndex(): number {
    return ['today', 'week', 'month', 'custom'].indexOf(this.dateFilterMode);
  }

  setDateFilterMode(mode: 'today' | 'week' | 'month' | 'custom'): void {
    if (mode === 'custom') {
      this.selectCustomDateFilter();
      return;
    }
    this.applyDateFilterMode(mode);
  }

  private applyDateFilterMode(mode: 'today' | 'week' | 'month' | 'custom'): void {
    this.dateFilterMode = mode;
    this.showCustomDatePicker = mode === 'custom';
    if (mode !== 'custom') {
      this.resetActiveFilters();
    }
    this.refreshExpenses$.next();
    this.refreshVouchers$.next();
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
    this.customStartDate = start;
    this.customEndDate = end;
    this.resetActiveFilters();
    this.applyDateFilterMode('custom');
  }

  onCustomDateChange(): void {
    this.dateRangePicked = true;
    if (this.customStartDate && this.customEndDate) {
      this.resetActiveFilters();
      this.applyDateFilterMode('custom');
    }
  }

  /** Inclusive `yyyy-MM-dd` bounds of the active date filter (same rules as filterByDateMode). */
  private getDateModeRange(): { startDate: string; endDate: string } {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const fmt = (d: Date) => this.datePipe.transform(d, 'yyyy-MM-dd') || '';
    const todayStr = fmt(today);
    switch (this.dateFilterMode) {
      case 'week': {
        const start = new Date(today);
        start.setDate(today.getDate() - today.getDay());
        const end = new Date(start);
        end.setDate(start.getDate() + 6);
        return { startDate: fmt(start), endDate: fmt(end) };
      }
      case 'month': {
        const start = new Date(today.getFullYear(), today.getMonth(), 1);
        const end = new Date(today.getFullYear(), today.getMonth() + 1, 0);
        return { startDate: fmt(start), endDate: fmt(end) };
      }
      case 'custom':
        if (this.customStartDate && this.customEndDate) {
          return { startDate: this.customStartDate, endDate: this.customEndDate };
        }
        return { startDate: todayStr, endDate: todayStr };
      default:
        return { startDate: todayStr, endDate: todayStr };
    }
  }

  private filterByDateMode<T extends { date: string }>(expenses: T[]): T[] {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayStr = this.datePipe.transform(today, 'yyyy-MM-dd') || '';

    switch (this.dateFilterMode) {
      case 'today':
        return expenses.filter(e => e.date === todayStr);
      case 'week': {
        const dow = today.getDay();
        const startOfWeek = new Date(today);
        startOfWeek.setDate(today.getDate() - dow);
        const endOfWeek = new Date(startOfWeek);
        endOfWeek.setDate(startOfWeek.getDate() + 6);
        const s = this.datePipe.transform(startOfWeek, 'yyyy-MM-dd') || '';
        const e = this.datePipe.transform(endOfWeek, 'yyyy-MM-dd') || '';
        return expenses.filter(exp => exp.date >= s && exp.date <= e);
      }
      case 'month': {
        const monthStr = this.datePipe.transform(today, 'yyyy-MM') || '';
        return expenses.filter(exp => exp.date?.startsWith(monthStr));
      }
      case 'custom':
        if (this.customStartDate && this.customEndDate) {
          return expenses.filter(exp => exp.date >= this.customStartDate && exp.date <= this.customEndDate);
        }
        return expenses.filter(e => e.date === todayStr);
      default:
        return expenses.filter(e => e.date === todayStr);
    }
  }

  getFilterLabel(): string {
    const lang = this.translate.currentLang || this.translate.getDefaultLang();
    const isMy = lang === 'my';
    const today = new Date();

    const toMy = (n: number) =>
      new Intl.NumberFormat('my-MM', { numberingSystem: 'mymr', useGrouping: false }).format(n);

    const myMonth = (d: Date): string => {
      const en = this.datePipe.transform(d, 'MMMM') as keyof typeof BURMESE_MONTH_FULL_NAMES;
      return BURMESE_MONTH_FULL_NAMES[en] ?? en;
    };

    const myMonthShort = (d: Date): string => {
      const en = this.datePipe.transform(d, 'MMM', undefined, 'en') as keyof typeof BURMESE_MONTH_ABBREVIATIONS;
      return BURMESE_MONTH_ABBREVIATIONS[en] ?? en;
    };

    // Same pattern as FormatService/date filter labels: "၃၀ နို ၂၀၂၆" / "Nov 30, 2026".
    const fmt = (d: Date, withYear = true): string => {
      if (isMy) {
        const base = `${toMy(d.getDate())} ${myMonthShort(d)}`;
        return withYear ? `${base} ${toMy(d.getFullYear())}` : base;
      }
      return withYear
        ? (this.datePipe.transform(d, 'MMM d, yyyy') || '')
        : (this.datePipe.transform(d, 'MMM d') || '');
    };

    const parseLocal = (s: string) => new Date(s + 'T00:00:00');

    switch (this.dateFilterMode) {
      case 'today':
        return fmt(today);

      case 'week': {
        const start = new Date(today);
        start.setDate(today.getDate() - today.getDay());
        const end = new Date(start);
        end.setDate(start.getDate() + 6);
        return `${fmt(start, false)} – ${fmt(end)}`;
      }

      case 'month':
        return isMy
          ? `${myMonth(today)} ${toMy(today.getFullYear())}`
          : (this.datePipe.transform(today, 'MMMM yyyy') || '');

      case 'custom': {
        if (this.customStartDate && this.customEndDate) {
          const s = parseLocal(this.customStartDate);
          const e = parseLocal(this.customEndDate);
          if (this.customStartDate === this.customEndDate) return fmt(e);
          return `${fmt(s, false)} – ${fmt(e)}`;
        }
        return this.customStartDate ? fmt(parseLocal(this.customStartDate)) : '';
      }

      default:
        return '';
    }
  }

  resetFilter(): void {
    const todayFormatted = this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '';
    this._selectedDate$.next(todayFormatted);
    this.dateFilterMode = 'today';
    this.showCustomDatePicker = false;
    this.customStartDate = '';
    this.customEndDate = '';
    this.resetActiveFilters();
    this.refreshExpenses$.next();
    this.refreshVouchers$.next();
  }

  filterByCurrency(currency: string): void {
    this._activeCategoryFilter$.next(null);
    this._activeCurrencyFilter$.next(currency);
  }

  filterByCategory(category: string): void {
    this._activeCurrencyFilter$.next(null);
    this._activeCategoryFilter$.next(category);
  }

  async openCamera(): Promise<void> {
    try {
      if (Capacitor.isNativePlatform()) {
        const perms = await Camera.requestPermissions({ permissions: ['camera'] });
        if (perms.camera === 'denied') {
          Toast.fire({ icon: 'error', title: this.translate.instant('PERMISSION_CAMERA_DENIED') });
          return;
        }
      }
      const result = await Camera.takePhoto({ quality: 85 });
      if (result.webPath) {
        await this.appendFromWebPath(result.webPath, `camera_${Date.now()}.jpg`);
      }
    } catch (e: any) {
      if (!e?.message?.toLowerCase().includes('cancel')) {
        Toast.fire({ icon: 'error', title: e?.message || 'Camera error' });
      }
    }
  }

  openGallery(): void {
    this.galleryFileInput.nativeElement.value = '';
    this.galleryFileInput.nativeElement.click();
  }

  private async appendFromWebPath(webPath: string, filename: string): Promise<void> {
    if (this.voucherImageCount >= this.MAX_VOUCHER_IMAGES) {
      Toast.fire({ icon: 'warning', title: this.translate.instant('VOUCHER_ERROR_MAX_IMAGES', { max: this.MAX_VOUCHER_IMAGES }) });
      return;
    }
    const response = await fetch(webPath);
    const blob = await response.blob();
    const file = new File([blob], filename, { type: blob.type || 'image/jpeg' });
    this.selectedVoucherFiles.push(file);
    this.voucherPreviewUrls.push(URL.createObjectURL(file));
    this.voucherForm.patchValue({ imageFile: 'set' });
    this.voucherForm.get('imageFile')?.markAsTouched();
  }

  getCategoryStyle(categoryName: string): Record<string, string> {
    return { '--cat-hue': String(this.getIconHueForCategory(categoryName)) };
  }

  getIconHueForCategory(categoryName: string): number {
    return getIconHue(this.categoryList.find(c => c.name === categoryName)?.icon);
  }

  formatCount(n: number): string {
    return this.formatService.formatCount(n);
  }

  // ── Swal-based Edit ────────────────────────────────────────────────────────
  // ── Edit — reuses the Add-Expense modal (same custom category/date
  //    pickers as adding) instead of the old SweetAlert HTML form, so add
  //    and edit share one look and behavior. ──
  startEdit(expense: IExpense): void {
    this.editingExpense = expense;
    // Personal: one form, where the amount is the total. An older record
    // saved as quantity × price keeps its quantity and unit (hidden) and
    // shows its total; group: the full form (set BEFORE patching, since
    // quick mode resets quantity/unit).
    const personal = this.isPersonalExpenseSpace;
    this.setQuickMode(personal);
    const quantity = expense.quantity ?? 1;
    this.newExpenseForm.patchValue({
      date: expense.date,
      category: expense.category,
      itemName: expense.itemName || '',
      quantity,
      unit: expense.unit || '',
      price: personal ? (Number(expense.totalCost) || quantity * (Number(expense.price) || 0)) : expense.price,
      walletId: expense.walletId || DEFAULT_WALLET_ID,
    });
    this.openAddModal('expense');
  }
  // ─────────────────────────────────────────────────────────────────────────

  onDelete(expenseId: string): void {
    if (!this.canManageExpenseRecords) {
      return;
    }
    Swal.fire({
      title: this.translate.instant('CONFIRM_DELETE_TITLE'),
      text: this.translate.instant('CONFIRM_DELETE_EXPENSE'),
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: this.translate.instant('DELETE_BUTTON'),
      cancelButtonText: this.translate.instant('CANCEL_BUTTON'),
      reverseButtons: true
    }).then(async result => {
      if (result.isConfirmed) {
        this.isSaving = true;
        this.cdr.markForCheck();
        try {
          await this.expenseService.deleteExpense(expenseId);
          Toast.fire({ icon: 'success', title: this.translate.instant('EXPENSE_DELETED_SUCCESS') });
          this.refreshExpenses$.next();
        } catch (error: any) {
          Toast.fire({ icon: 'error', title: error.message || this.translate.instant('DATA_DELETE_ERROR') });
        } finally {
          this.isSaving = false;
          this.cdr.markForCheck();
        }
      }
    });
  }

  private getExpenseCreatorName(expense: IExpense): string {
    return expense.userDisplayName || expense.createdByName || 'Former Member';
  }

  private getExpenseCreatorPhotoURL(expense: IExpense): string | null {
    return expense.userPhotoURL || expense.createdByPhotoURL || null;
  }

  private getUserAvatarHue(name: string): number {
    let hash = 0;
    for (const char of Array.from(name || 'User')) {
      hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0;
    }
    return Math.abs(hash) % 360;
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  private getUserAvatarHtml(name: string, photoURL: string | null, size = 25): string {
    const safeName = this.escapeHtml(name || 'User');
    const safePhotoURL = photoURL ? this.escapeHtml(photoURL) : '';
    const hue = this.getUserAvatarHue(name);
    const personIcon = personIconSvg(Math.round(size * 0.68));
    const fallbackDisplay = safePhotoURL ? 'none' : 'inline-flex';
    const imageHtml = safePhotoURL
      ? `<img src="${safePhotoURL}" alt="${safeName}" style="width:100%;height:100%;object-fit:cover;display:block;" onerror="this.style.display='none';this.nextElementSibling.style.display='inline-flex';">`
      : '';

    return `
      <span title="${safeName}" style="width:${size}px;height:${size}px;display:inline-flex;align-items:center;justify-content:center;overflow:hidden;border-radius:50%;border:1px solid hsl(${hue} 82% 64%);background:linear-gradient(135deg, hsl(${hue} 82% 52%), hsl(${(hue + 34) % 360} 82% 42%));color:#ffffff;font-size:${Math.max(10, Math.round(size * 0.45))}px;font-weight:800;line-height:1;text-transform:uppercase;text-shadow:0 1px 2px rgba(0,0,0,0.22);box-shadow:inset 0 0 0 1px rgba(255,255,255,0.2),0 4px 10px rgba(2,8,23,0.18);vertical-align:middle;">
        ${imageHtml}
        <span style="display:${fallbackDisplay};align-items:center;justify-content:center;width:100%;height:100%;">${personIcon}</span>
      </span>`;
  }

  @HostListener('window:resize')
  onWindowResize(): void {
    this.isDesktopView = window.innerWidth >= DESKTOP_BREAKPOINT;
  }

  showExpenseInfo(expense: IExpense): void {
    const isDark = !document.body.classList.contains('light-mode');
    const bg = isDark ? '#12151c' : '#ffffff';
    const textColor = isDark ? '#e5e7eb' : '#111827';
    const subColor = isDark ? '#9ca3af' : '#6b7280';
    const border = isDark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.08)';
    const surfaceAlt = isDark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)';
    const accent = '#0b74ff';
    const isPersonal = this.userProfile?.accountType === 'personal';
    const iconFilter = isDark ? 'invert(1) brightness(2)' : 'none';

    const row = (iconSvg: string, label: string, value: string, color = textColor, noBorder = false) => `
    <div style="display:flex;align-items:flex-start;gap:0.6rem;padding:0.55rem 0;${noBorder ? '' : `border-bottom:1px solid ${border};`}">
      <span style="font-size:1rem;flex-shrink:0;line-height:1.5;">${iconSvg}</span>
      <div style="flex:1;min-width:0;">
        <div style="font-size:0.6rem;font-weight:700;letter-spacing:0.09em;text-transform:uppercase;color:${subColor};margin-bottom:0.1rem;">${label}</div>
        <div style="font-size:0.85rem;font-weight:600;color:${color};word-break:break-word;">${value}</div>
      </div>
    </div>`;

    const fieldLabel = (field: string): string => {
      const map: Record<string, string> = {
        itemName: this.translate.instant('EXPENSE_ITEM_NAME_LABEL'),
        // `price` is the persisted field name; in the personal experience it
        // represents the complete expense, so never expose that storage term.
        price: this.translate.instant(isPersonal ? 'AMOUNT' : 'PRICE_LABEL'),
        quantity: this.translate.instant('QUANTITY_LABEL'),
        unit: this.translate.instant('EXPENSE_UNIT_LABEL'),
        category: this.translate.instant('EXPENSE_CATEGORY_LABEL'),
        date: this.translate.instant('EXPENSE_DATE_LABEL'),
      };
      return map[field] || field;
    };

    const rawHistory = (expense as any).editHistory;
    type HistoryEntry = {
      editedAt: string; editedByName: string; editedBy: string;
      changes: Record<string, { from: any; to: any }>;
    };
    const historyEntries: HistoryEntry[] = rawHistory
      ? (Object.values(rawHistory) as HistoryEntry[]).sort((a, b) =>
        new Date(a.editedAt).getTime() - new Date(b.editedAt).getTime()
      )
      : [];

    let rows = '';

    rows += row(`<img src="../../assets/icons/shopping-bag.png" alt="bill" style="width:25px;height:25px;filter:${iconFilter};vertical-align:middle;">`, this.translate.instant('EXPENSE_ITEM_NAME_LABEL'), expense.itemName || '—');
    rows += row(`<img src="../../assets/icons/price-tag.png" alt="tag" style="width:25px;height:25px;filter:${iconFilter};vertical-align:middle;">`, this.translate.instant('EXPENSE_CATEGORY_LABEL'), expense.category || '—', accent);
    const quantityValue = Number(expense.quantity);
    const priceValue = Number(expense.price);
    const hasQuantity = Number.isFinite(quantityValue) && quantityValue > 1;
    const hasPrice = hasQuantity && Number.isFinite(priceValue) && priceValue > 0;

    if (hasQuantity) {
      const quantityText = `${this.formatLocalizedNumber(quantityValue)}${expense.unit ? ' ' + expense.unit : ''}`;
      rows += row(`<img src="../../assets/icons/item.png" alt="quantity" style="width:25px;height:25px;filter:${iconFilter};vertical-align:middle;">`, this.translate.instant('QUANTITY_LABEL'), quantityText);
    }

    if (hasPrice) {
      rows += row(`<img src="../../assets/icons/bill.svg" alt="amount" style="width:25px;height:25px;filter:${iconFilter};vertical-align:middle;">`, this.translate.instant(isPersonal ? 'AMOUNT' : 'PRICE_LABEL'), this.formatService.formatAmountWithSymbol(priceValue, expense.currency));
    }

    const amt = this.formatService.formatAmountWithSymbol(expense.totalCost, expense.currency);
    rows += row(`<img src="../../assets/icons/money-bag.png" alt="money-bag" style="width:25px;height:25px;filter:${iconFilter};vertical-align:middle;">`, this.translate.instant(isPersonal ? 'AMOUNT' : 'TOTAL_COST_LABEL'), amt, accent);

    if (!isPersonal && expense.createdByName) {
      const dt = expense.createdAt ? this.formatService.formatLocalizedDate(expense.createdAt, 'longDateTime') : '';
      const creatorName = this.getExpenseCreatorName(expense);
      const creatorAvatar = this.getUserAvatarHtml(
        creatorName,
        this.getExpenseCreatorPhotoURL(expense),
      );
      rows += row(creatorAvatar, this.translate.instant('CREATED_BY_LABEL'), `${this.escapeHtml(creatorName)}${dt ? ' · ' + this.escapeHtml(dt) : ''}`);
    }

    if (historyEntries.length > 0) {
      rows += `<div style="margin-top:0.6rem;margin-bottom:0.3rem;font-size:0.6rem;font-weight:700;letter-spacing:0.09em;text-transform:uppercase;color:${subColor};">
        ── ${this.translate.instant('EDIT_HISTORY_LABEL')} ──
      </div>`;

      historyEntries.forEach((entry, idx) => {
        const isLast = idx === historyEntries.length - 1;
        const dt = this.formatService.formatLocalizedDate(entry.editedAt, 'longDateTime');

        const whoWhen = isPersonal
          ? dt
          : `${entry.editedByName} · ${dt}`;

        const changeLines = Object.entries(entry.changes)
          .map(([field, { from, to }]) =>
            `<span style="color:${subColor};">${fieldLabel(field)}:</span> ` +
            `<span style="text-decoration:line-through;opacity:0.5;">${from}</span> ` +
            `→ <span style="color:${accent};">${to}</span>`
          ).join('<br>');

        rows += `
          <div style="background:${surfaceAlt};border-radius:8px;padding:0.55rem 0.7rem;margin-bottom:0.35rem;${isLast ? '' : `border-bottom:1px solid ${border};`}">
            <div style="font-size:0.72rem;color:${subColor};margin-bottom:0.3rem;"><img src="../../assets/icons/pencil-crayon.svg" alt="pencil" style="width:15px;height:15px;filter:${iconFilter};vertical-align:middle;"> ${whoWhen}</div>
            <div style="font-size:0.82rem;line-height:1.6;">${changeLines}</div>
          </div>`;
      });
    }

    const html = `<div style="text-align:left;">${rows}</div>`;

    Swal.fire({
      html,
      background: bg,
      color: textColor,
      confirmButtonText: this.translate.instant('OK_BUTTON'),
      confirmButtonColor: accent,
      customClass: { popup: 'exp-info-swal' },
      width: '380px',
    });
  }

  formatLocalizedNumber(amount: number): string {
    const lang = this.translate.currentLang;
    if (lang === 'my') return new Intl.NumberFormat('my-MM', { numberingSystem: 'mymr' }).format(amount);
    return amount.toLocaleString(lang);
  }
}
