import { Component, OnDestroy, OnInit, inject, ViewChild, ElementRef } from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import {
  FormBuilder,
  FormGroup,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';
import { Observable, of, map, firstValueFrom, combineLatest, Subscription, BehaviorSubject, Subject } from 'rxjs';
import { switchMap, tap, catchError, distinctUntilChanged, takeUntil, take } from 'rxjs/operators';
import { AuthService } from '../../services/auth';
import { getActiveGroupId, getCurrentSpaceRole, isPersonalContext, UserDataService, UserProfile } from '../../services/user-data';
import { DebtReminderService } from '../../services/debt-reminder.service';
import { AppLockService } from '../../services/app-lock.service';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { LucideAngularModule, Save, Trash2, Plus, ChevronDown, ChevronUp, X, Bell, BellOff, Clock, Camera as LucideCamera, Images, Moon, Monitor, Sun, CalendarRange, Pencil, PencilLine, Settings2, ShieldAlert, KeyRound, Eye, EyeOff, CircleCheckBig, Circle, Check, Lock, Info, LogOut, ChevronRight, Shield, Coins, HandCoins, LockKeyhole } from 'lucide-angular';
import { Router, RouterModule } from '@angular/router';
import { App as CapacitorApp } from '@capacitor/app';
import { APP_VERSION } from '../../core/constants/app.constants';
import { updateProfile } from '@angular/fire/auth';
import { HttpClient } from '@angular/common/http';
import { Camera } from '@capacitor/camera';
import { Capacitor } from '@capacitor/core';
import { environment } from '../../../environments/environment';
import { FormsModule } from '@angular/forms';
import { APP_LANGUAGES, APP_LANGUAGE_CODES, AVAILABLE_CURRENCIES } from '../../core/constants/app.constants';
import { DateRangeInputComponent } from '../common/date-range-input/date-range-input.component';
import { toLocalDateKey } from '../../services/date-filter.service';
import { CustomBudgetPeriod, CustomBudgetPeriodService } from '../../services/custom-budget-period.service';
import { DataManagerService } from '../../services/data-manager';
import { SpaceContextService } from '../../services/space-context.service';
import { SpaceDataService } from '../../services/space-data.service';
import { FormatService } from '../../services/format.service';
import { AppTheme, ThemeService } from '../../services/theme.service';
import { NotificationService, NotificationSettingsState } from '../../services/notification.service';
import Swal from 'sweetalert2';
import { createAppToast } from '../../services/toast';
import { CurrentSpaceTitleComponent } from '../common/current-space-title/current-space-title.component';
import { UserAvatarComponent } from '../common/user-avatar/user-avatar.component';
import { ImageCropperComponent } from '../common/image-cropper/image-cropper.component';
import { ImageUploadService } from '../../services/image-upload.service';
import { CustomSelectComponent, SelectOption } from '../common/custom-select/custom-select.component';
import { passwordComplexityValidator, passwordsMatchValidator } from '../../utils/form-validators';

import { SwipeToCloseDirective } from '../../directives/swipe-to-close.directive';
import { BrandLoaderComponent } from '../common/brand-loader/brand-loader.component';
import { focusAfterOpen } from '../../utils/focus-after-open';
export const AVAILABLE_BUDGET_PERIODS = [
  { code: null, nameKey: 'BUDGET_PERIOD.NONE' },
  { code: 'weekly', nameKey: 'BUDGET_PERIOD.WEEKLY' },
  { code: 'monthly', nameKey: 'BUDGET_PERIOD.MONTHLY' },
  { code: 'yearly', nameKey: 'BUDGET_PERIOD.YEARLY' },
];

const Toast = createAppToast();

@Component({
  selector: 'app-user-profile',
  standalone: true,
  imports: [SwipeToCloseDirective, 
    CommonModule,
    ReactiveFormsModule,
    TranslateModule,
    LucideAngularModule,
    FormsModule,
    DateRangeInputComponent,
    CurrentSpaceTitleComponent,
    UserAvatarComponent,
    ImageCropperComponent,
    CustomSelectComponent,
    RouterModule,
    BrandLoaderComponent,
  ],
  providers: [DatePipe],
  templateUrl: './user-profile.html',
  styleUrls: ['./user-profile.css'],
})
export class UserProfileComponent implements OnInit, OnDestroy {
  private authService = inject(AuthService);
  private userDataService = inject(UserDataService);
  private http = inject(HttpClient);
  private imageUploadService = inject(ImageUploadService);
  private fb = inject(FormBuilder);
  private translate = inject(TranslateService);
  private datePipe = inject(DatePipe);
  private customBudgetPeriodService = inject(CustomBudgetPeriodService);
  private dataManager = inject(DataManagerService);
  private spaceContextService = inject(SpaceContextService);
  private spaceDataService = inject(SpaceDataService);
  private themeService = inject(ThemeService);
  private notificationService = inject(NotificationService);
  public formatService = inject(FormatService);

  // Budget periods are a personal-expense planning feature. Inventory-enabled
  // shop spaces use transaction date filters and stock snapshots instead.
  readonly isInventorySpace$ = this.authService.userProfile$.pipe(
    switchMap(profile => this.spaceContextService.isInventoryEnabled$(profile)),
  );

  // Debt due-date reminders are local notifications (phone only) for the
  // personal space's debts, so the switch is shown only there.
  readonly debtReminders = inject(DebtReminderService);
  readonly appLock = inject(AppLockService);
  isAppLockBusy = false;
  readonly isPersonalSpace$ = this.authService.userProfile$.pipe(map(profile => isPersonalContext(profile)));
  isDebtReminderBusy = false;

  userProfileForm: FormGroup;
  userDisplayData$: Observable<any>;
  userPhotoUrl$: Observable<string | null>;
  private photoUrlOverride = new BehaviorSubject<string | null>(null);
  public userRole: string | null = null;
  public accountType: string | null = null;
  private groupId: string | null = null;
  private spaceId: string | null = null;

  selectedLanguage: string = 'my';
  selectedCurrency: string = 'MMK';
  selectedBudgetPeriod: string | null = null;
  // Tracks the last-confirmed currency so a cancelled change can be
  // reverted (see the currency valueChanges subscription in the constructor).
  private previousCurrency: string | null = null;
  appTheme: AppTheme = 'system';
  private readonly themeSubscription = new Subscription();
  private readonly destroy$ = new Subject<void>();
  availableBudgetPeriods = AVAILABLE_BUDGET_PERIODS;
  translatedBudgetPeriods: any[] = [];
  availableCurrencies = AVAILABLE_CURRENCIES;
  translatedCurrencies: any[] = [];
  budgetPeriodSelectOptions: SelectOption[] = [];
  currencySelectOptions: SelectOption[] = [];
  readonly languageSelectOptions: SelectOption[] = APP_LANGUAGES.map((language) => ({
    value: language.code,
    label: language.label,
    prefix: language.flag,
  }));
  customBudgetPeriods: CustomBudgetPeriod[] = [];
  showCustomDateRange = false;
  isCustomBudgetListCollapsed = true;
  notificationState: NotificationSettingsState = {
    supported: false,
    permission: 'unsupported',
    enabled: false,
    dailyReminderEnabled: false,
    tokenCount: 0,
  };
  isNotificationBusy = false;
  notificationError = '';
  notificationBusyTarget: 'master' | 'daily' | null = null;

  get isCustomPeriodSelected(): boolean {
    const selectedPeriodId = this.userProfileForm.get('budgetPeriod')?.value;
    if (!selectedPeriodId) {
      return false;
    }
    return this.customBudgetPeriods.some(p => p.id === selectedPeriodId);
  }

  /** A group member who can see, but not change, the space's currency/budget period. */
  get isSettingsLockedForMember(): boolean {
    return this.accountType === 'group' && !this.canEditSettings;
  }

  /** Translation key for the hero's role badge (owner/admin/member). */
  roleLabelKey(role: string | null | undefined): string {
    if (role === 'owner') return 'NAV_OWNER';
    if (role === 'admin') return 'NAV_ADMIN';
    return 'NAV_MEMBER';
  }

  get canEditSettings(): boolean {
    if (this.accountType !== 'group') {
      return true; // Personal account users can always edit
    }
    return this.userRole === 'admin' || this.userRole === 'owner';
  }

  get isNotificationReady(): boolean {
    return (
      this.notificationState.enabled &&
      this.notificationState.permission === 'granted' &&
      this.notificationState.tokenCount > 0
    );
  }

  get isNotificationEnabled(): boolean {
    return this.notificationState.enabled;
  }

  get canEnableNotifications(): boolean {
    return (
      !this.isNotificationBusy &&
      this.notificationState.supported &&
      !this.notificationState.enabled
    );
  }

  get canDisableNotifications(): boolean {
    return !this.isNotificationBusy && this.notificationState.enabled;
  }

  get canToggleDailyReminder(): boolean {
    return !this.isNotificationBusy && this.notificationState.enabled;
  }

  get canChangeNotificationEnabled(): boolean {
    return this.notificationState.enabled
      ? this.canDisableNotifications
      : this.canEnableNotifications;
  }

  @ViewChild('avatarFileInput') avatarFileInput!: ElementRef<HTMLInputElement>;

  readonly iconPlus = Plus;
  readonly iconSave = Save;
  readonly iconPencil = Pencil;
  readonly iconPencilLine = PencilLine;
  readonly iconTimes = X;
  readonly iconTrash2 = Trash2;
  readonly iconChevronDown = ChevronDown;
  readonly iconChevronUp = ChevronUp;
  readonly iconBell = Bell;
  readonly iconBellOff = BellOff;
  readonly iconClock = Clock;
  readonly iconHandCoins = HandCoins;
  readonly iconCamera = LucideCamera;
  readonly iconMoon = Moon;
  readonly iconMonitor = Monitor;
  readonly iconSun = Sun;
  readonly iconCalendarRange = CalendarRange;
  readonly iconSettings2 = Settings2;
  readonly iconShieldAlert = ShieldAlert;
  readonly iconKeyRound = KeyRound;
  readonly iconAppLock = LockKeyhole;
  readonly iconEye = Eye;
  readonly iconEyeOff = EyeOff;
  readonly iconCheckCircle = CircleCheckBig;
  readonly iconCircle = Circle;
  readonly iconX = X;
  readonly iconLock = Lock;
  readonly iconCheck = Check;
  readonly iconInfo = Info;
  readonly iconLogOut = LogOut;
  readonly iconChevronRight = ChevronRight;
  readonly iconShield = Shield;
  readonly iconCoins = Coins;

  private readonly router = inject(Router);
  /** Shown at the bottom of the profile; the real installed version on native builds. */
  appVersion = APP_VERSION;
  isLoggingOut = false;
  imageLoadError: boolean = false;
  isEditingName: boolean = false;
  isFormReady: boolean = false;
  isDeletingAccount: boolean = false;
  isUploadingAvatar = false;
  // Only email/password accounts have a password to change — Google
  // accounts hide the row entirely below.
  isPasswordAccount = false;
  isChangingPassword = false;
  isChangePasswordModalOpen = false;
  showCurrentPassword = false;
  showNewPassword = false;
  showConfirmPassword = false;
  changePasswordForm: FormGroup;

  // Create Custom Budget Period — same full-screen overlay as Change Password.
  isBudgetPeriodModalOpen = false;
  budgetPeriodForm: FormGroup;

  constructor() {
    this.userProfileForm = this.fb.group({
      displayName: ['', [Validators.required, Validators.maxLength(50)]],
      currency: ['MMK', Validators.required],
      budgetPeriod: [null],
      budgetStartDate: [{ value: null, disabled: true }],
      budgetEndDate: [{ value: null, disabled: true }],
    });

    this.changePasswordForm = this.fb.group({
      currentPassword: ['', Validators.required],
      newPassword: ['', [Validators.required, Validators.minLength(8), Validators.maxLength(4096), passwordComplexityValidator]],
      confirmPassword: ['', Validators.required],
    }, { validators: passwordsMatchValidator });

    this.budgetPeriodForm = this.fb.group({
      name: ['', [Validators.required, Validators.maxLength(50)]],
      startDate: ['', Validators.required],
      endDate: ['', Validators.required],
    });

    const getRole = (profile: UserProfile | null | undefined): string => {
      if (!profile) {
        return 'N/A';
      }

      return getCurrentSpaceRole(profile) || 'owner';
    };

    this.userDisplayData$ = this.authService.currentUser$.pipe(
      switchMap((user) => {
        if (user && user.uid) {
          return this.userDataService.getUserProfile(user.uid).pipe(
            switchMap(profile => {
              if (!profile) return of(null);

              this.accountType = profile.accountType || 'personal';
              this.userRole = getRole(profile);
              this.groupId = getActiveGroupId(profile);

              this.syncSettingsControlState();

              // Patch non-space-specific form values only.
              // Budget period is owned by ngOnInit's userProfile$ subscription
              // to avoid being overwritten by re-emissions of the raw profile.
              this.userProfileForm.patchValue({
                displayName: profile.displayName || user.displayName || '',
                currency: profile.currency || 'MMK',
              }, { emitEvent: false });
              this.selectedCurrency = profile.currency || 'MMK';
              this.previousCurrency = this.selectedCurrency;

              // Fetch group name if accountType is 'group'
              const activeGroupId = getActiveGroupId(profile);
              const groupName$ = (profile.currentSpaceType === 'group' || profile.accountType === 'group') && activeGroupId
                ? this.spaceContextService.getSpace(activeGroupId).pipe(map(space => space?.name ?? null))
                : of(null);

              return combineLatest([groupName$, this.authService.userProfile$]).pipe(
                map(([groupName, mergedProfile]) => {
                  const effectiveRole = getRole(mergedProfile || profile);
                  this.userRole = effectiveRole;
                  this.accountType = mergedProfile?.accountType || this.accountType;
                  this.groupId = getActiveGroupId(mergedProfile || profile);
                  this.spaceId = this.spaceDataService.getCurrentSpaceId(mergedProfile || profile);
                  this.syncSettingsControlState();
                  // group member ဆို mergedProfile မှာ group currency ရှိပြီးသား
                  const effectiveCurrency = mergedProfile?.currency || profile.currency || 'MMK';

                  // form ကိုလည်း group currency နဲ့ update လုပ်ပါ
                  this.userProfileForm.patchValue({
                    currency: effectiveCurrency
                  }, { emitEvent: false });
                  this.selectedCurrency = effectiveCurrency;
                  this.previousCurrency = effectiveCurrency;

                  return ({
                    email: profile.email || user.email || 'N/A',
                    createdAt: profile.createdAt || (user.metadata as any).creationTime || new Date().toISOString(),
                    currency: effectiveCurrency,   // ← group currency သုံးတယ်
                    budgetPeriod: mergedProfile?.budgetPeriod || profile.budgetPeriod || null,
                    budgetStartDate: mergedProfile?.budgetStartDate || profile.budgetStartDate || null,
                    budgetEndDate: mergedProfile?.budgetEndDate || profile.budgetEndDate || null,
                    roles: effectiveRole,
                    accountType: mergedProfile?.accountType || this.accountType,
                    groupName: groupName
                  });
                })
              );
            }),
            catchError((err) => {
              console.error('Error fetching user profile data:', err);
              Swal.fire({ icon: 'error', title: this.translate.instant('ERROR_TITLE'), text: this.translate.instant('PROFILE_FETCH_ERROR') });
              return of(null);
            })
          );
        }
        return of(null);
      })
    );

    this.userPhotoUrl$ = combineLatest([
      this.authService.userProfile$.pipe(map((profile) => profile?.photoURL || null)),
      this.photoUrlOverride,
    ]).pipe(
      map(([dbUrl, overrideUrl]) => {
        this.imageLoadError = false;
        if (overrideUrl === '') return null;
        return overrideUrl ?? dbUrl;
      })
    );

    // ✅ isFormReady flag — initial patch ပြီးမှသာ autoSave trigger ဖြစ်မည်
    setTimeout(() => { this.isFormReady = true; }, 500);

    // U1: takeUntil so these don't outlive the component
    this.userProfileForm.get('budgetPeriod')?.valueChanges
      .pipe(takeUntil(this.destroy$))
      .subscribe((periodId) => {
        this.handleBudgetPeriodChange(periodId);
        if (this.isFormReady && periodId != null && periodId !== 'custom') {
          this.autoSaveField('budgetPeriod');
        }
      });

    this.userProfileForm.get('currency')?.valueChanges
      .pipe(takeUntil(this.destroy$))
      .subscribe(async (currency) => {
        if (!this.isFormReady || !currency || currency === this.previousCurrency) {
          return;
        }

        const confirmed = await this.confirmCurrencyChange(this.previousCurrency, currency);
        if (!confirmed) {
          // Revert the select back without re-triggering this subscription.
          this.userProfileForm.get('currency')?.setValue(this.previousCurrency, { emitEvent: false });
          return;
        }

        this.previousCurrency = currency;
        this.selectedCurrency = currency;
        this.autoSaveField('currency');
      });

  }

  ngOnInit(): void {
    if (Capacitor.isNativePlatform()) {
      CapacitorApp.getInfo()
        .then((info) => { this.appVersion = info.version; })
        .catch(() => undefined); // keep the fallback version
    }
    const storedLang = localStorage.getItem('selectedLanguage');
    if (storedLang) {
      this.selectedLanguage = storedLang;
      this.translate.use(storedLang);
    } else {
      const browserLang = this.translate.getBrowserLang();
      this.selectedLanguage = browserLang && APP_LANGUAGE_CODES.includes(browserLang) ? browserLang : 'my';
      this.translate.use(this.selectedLanguage);
    }

    this.themeSubscription.add(
      this.themeService.theme$.subscribe((theme) => {
        this.appTheme = theme;
      })
    );

    this.authService.currentUser$.pipe(takeUntil(this.destroy$)).subscribe((user) => {
      this.isPasswordAccount = user?.providerData[0]?.providerId === 'password';
    });

    // U2: takeUntil to prevent leak on singleton TranslateService
    this.translate.onLangChange.pipe(takeUntil(this.destroy$)).subscribe(() => {
      this.translateCurrencyNames();
      this.translateBudgetPeriodNames();
    });

    this.translateCurrencyNames();
    this.translateBudgetPeriodNames();
    void this.refreshNotificationState();

    // Periods stream: only restarts when spaceId/uid changes, not on every profile save.
    // combineLatest ensures we still react to profile updates without dropping the live periods subscription.
    const spaceKey$ = this.authService.userProfile$.pipe(
      map(profile => ({
        uid: profile?.uid ?? null,
        spaceId: profile ? this.spaceDataService.getCurrentSpaceId(profile) : null,
      })),
      distinctUntilChanged((a, b) => a.uid === b.uid && a.spaceId === b.spaceId)
    );

    // U3: takeUntil to prevent leak from long-lived userProfile$ subscription
    combineLatest([
      spaceKey$.pipe(
        switchMap(({ uid, spaceId }) => uid
          ? this.customBudgetPeriodService.getCustomBudgetPeriods(uid, spaceId)
          : of([] as CustomBudgetPeriod[])
        )
      ),
      this.authService.userProfile$,
    ]).pipe(takeUntil(this.destroy$)).subscribe(([periods, profile]) => {
      this.customBudgetPeriods = periods.sort((a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime());
      this.rebuildBudgetPeriodOptions();
      if (profile) {
        const rawId = profile.selectedBudgetPeriodId ?? null;
        const customMatch = !!rawId && periods.some(p => p.id === rawId);
        // Only use selectedBudgetPeriodId if it actually exists in the loaded list.
        // Fall back to standard budgetPeriod so a stale/cross-space ID never shows a blank dropdown.
        const periodId = customMatch
          ? rawId
          : (profile.budgetPeriod && profile.budgetPeriod !== 'custom' ? profile.budgetPeriod : null);
        this.userProfileForm.patchValue({
          budgetPeriod: periodId,
          budgetStartDate: profile.budgetStartDate || null,
          budgetEndDate: profile.budgetEndDate || null,
        }, { emitEvent: false });
      }
      this.handleBudgetPeriodChange(this.userProfileForm.get('budgetPeriod')?.value, true);
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    this.themeSubscription.unsubscribe();
    document.body.classList.remove('prof-pw-modal-open');
    document.body.classList.remove('prof-bp-modal-open');
  }

  trackByPeriodId(index: number, period: CustomBudgetPeriod): string {
    return period.id ?? String(index);
  }

  translateCurrencyNames() {
    const currentCurrency = this.userProfileForm.get('currency')?.value;
    this.translatedCurrencies = this.availableCurrencies.map((currency) => ({
      ...currency,
      name: this.translate.instant('CURRENCY_NAMES.' + currency.code),
    }));
    this.currencySelectOptions = this.translatedCurrencies.map(c => ({
      value: c.code,
      label: `${c.name} (${c.symbol})`,
    }));
    if (currentCurrency) {
      setTimeout(() => {
        this.userProfileForm.get('currency')?.setValue(currentCurrency, { emitEvent: false });
      }, 0);
    }
  }

  translateBudgetPeriodNames() {
    this.translatedBudgetPeriods = this.availableBudgetPeriods.map((period) => ({
      ...period,
      name: this.translate.instant(period.nameKey),
    }));
    this.rebuildBudgetPeriodOptions();
  }

  private rebuildBudgetPeriodOptions(): void {
    const standard = this.translatedBudgetPeriods.map(p => ({ value: p.code ?? '', label: p.name }));
    const custom = this.customBudgetPeriods.map(p => ({ value: p.id, label: p.name }));
    this.budgetPeriodSelectOptions = [...standard, ...custom];
  }

  private syncSettingsControlState(): void {
    const currencyControl = this.userProfileForm.get('currency');
    const budgetPeriodControl = this.userProfileForm.get('budgetPeriod');
    const startDateControl = this.userProfileForm.get('budgetStartDate');
    const endDateControl = this.userProfileForm.get('budgetEndDate');

    if (this.canEditSettings) {
      currencyControl?.enable({ emitEvent: false });
      budgetPeriodControl?.enable({ emitEvent: false });
    } else {
      currencyControl?.disable({ emitEvent: false });
      budgetPeriodControl?.disable({ emitEvent: false });
      startDateControl?.disable({ emitEvent: false });
      endDateControl?.disable({ emitEvent: false });
      return;
    }

    if (this.showCustomDateRange) {
      startDateControl?.enable({ emitEvent: false });
      endDateControl?.enable({ emitEvent: false });
    } else {
      startDateControl?.disable({ emitEvent: false });
      endDateControl?.disable({ emitEvent: false });
    }
  }

  handleBudgetPeriodChange(periodId: string | null, isInitialLoad = false): void {
    const startDateControl = this.userProfileForm.get('budgetStartDate');
    const endDateControl = this.userProfileForm.get('budgetEndDate');

    const customPeriod = this.customBudgetPeriods.find(p => p.id === periodId);

    if (customPeriod) {
      this.showCustomDateRange = true;
      startDateControl?.setValue(customPeriod.startDate, { emitEvent: false });
      endDateControl?.setValue(customPeriod.endDate, { emitEvent: false });
    } else {
      this.showCustomDateRange = periodId === 'custom';
    }

    this.syncSettingsControlState();
  }

  // ✅ Auto-save: budget period / currency ပြောင်းလဲတာနဲ့ ချက်ချင်း သိမ်းမယ်
  async autoSaveField(field: 'budgetPeriod' | 'currency'): Promise<void> {
    if (!this.canEditSettings) return;

    const currentUser = await firstValueFrom(this.authService.currentUser$);
    if (!currentUser) return;

    const formValues = this.userProfileForm.getRawValue();
    const isCustom = this.customBudgetPeriods.some(p => p.id === formValues.budgetPeriod);
    const isGroup = this.accountType === 'group' && !!this.groupId;
    const budgetFields = {
      budgetPeriod: isCustom ? 'custom' as const : formValues.budgetPeriod,
      budgetStartDate: isCustom ? formValues.budgetStartDate : null,
      budgetEndDate: isCustom ? formValues.budgetEndDate : null,
      selectedBudgetPeriodId: isCustom ? formValues.budgetPeriod : null,
    };

    // Currency and budget-period fields are both space-specific — a group
    // member's change belongs on the group's own space record (below), not
    // on their personal user profile. Writing it to the profile too (the
    // previous behavior) leaked a group's currency into "My Personal"
    // the next time that user switched back to their personal space, since
    // the personal space reads its currency straight from the profile.
    const userProfileData: Partial<UserProfile> = {};
    if (!isGroup) Object.assign(userProfileData, budgetFields, { currency: formValues.currency });

    try {
      if (Object.keys(userProfileData).length > 0) {
        await this.userDataService.updateUserProfile(currentUser.uid, userProfileData);
      }

      if (this.canEditSettings && isGroup) {
        await this.dataManager.updateGroupSettings(this.groupId!, {
          currency: formValues.currency,
          ...budgetFields,
        });
      }
      this.userProfileForm.markAsPristine();
      // No success toast: the select already shows the new value (errors still toast).
    } catch (error: any) {
      console.error('Auto-save error:', error);
      // U8: show error toast so user knows the save failed
      Toast.fire({ icon: 'error', title: this.translate.instant('PROFILE_UPDATE_ERROR') });
    }
  }

  // Changing currency re-filters every expense/budget/income view by the
  // new currency (see e.g. dashboard.ts's `profile.currency` filter), so
  // entries recorded in the old currency effectively disappear from view —
  // warn before committing the change, naming both currencies so it's
  // concrete rather than a generic notice.
  private async confirmCurrencyChange(fromCode: string | null, toCode: string): Promise<boolean> {
    const fromName = fromCode ? this.translate.instant('CURRENCY_NAMES.' + fromCode) : toCode;
    const toName = this.translate.instant('CURRENCY_NAMES.' + toCode);
    const result = await Swal.fire({
      icon: 'warning',
      title: this.translate.instant('CURRENCY_CHANGE_CONFIRM_TITLE'),
      text: this.translate.instant('CURRENCY_CHANGE_CONFIRM_TEXT', { from: fromName, to: toName })
        + (this.accountType === 'group' ? ' ' + this.translate.instant('CURRENCY_CHANGE_GROUP_NOTE') : ''),
      showCancelButton: true,
      confirmButtonText: this.translate.instant('CONTINUE_BUTTON'),
      cancelButtonText: this.translate.instant('CANCEL_BUTTON_LABEL'),
      reverseButtons: true,
    });
    return result.isConfirmed;
  }

  async logout(): Promise<void> {
    if (this.isLoggingOut) return;
    this.isLoggingOut = true;
    try {
      await this.authService.logout(true);
      this.router.navigate(['/login']);
    } catch (error) {
      console.error('Logout failed', error);
      this.isLoggingOut = false;
    }
  }

  // ✅ Display name: edit mode toggle
  startEditName(): void {
    this.isEditingName = true;
    setTimeout(() => {
      const input = document.getElementById('displayName') as HTMLInputElement;
      if (input) { input.focus(); input.select(); }
    }, 50);
  }

  cancelEditName(): void {
    this.isEditingName = false;
    // U4: take(1) so each cancel call creates exactly one emission then completes
    this.authService.currentUser$.pipe(
      take(1),
      switchMap(user => user ? this.userDataService.getUserProfile(user.uid).pipe(take(1)) : of(null)),
    ).subscribe(profile => {
      if (profile) {
        this.userProfileForm.patchValue({ displayName: profile.displayName || '' }, { emitEvent: false });
        this.userProfileForm.get('displayName')?.markAsPristine();
      }
    });
  }

  async saveDisplayName(): Promise<void> {
    const currentUser = await firstValueFrom(this.authService.currentUser$);
    if (!currentUser) return;
    const displayName = (this.userProfileForm.get('displayName')?.value || '').trim();
    try {
      await updateProfile(currentUser, { displayName });
      await this.userDataService.updateUserProfile(currentUser.uid, { displayName });
      this.userProfileForm.get('displayName')?.markAsPristine();
      this.isEditingName = false;
      Toast.fire({ icon: 'success', title: this.translate.instant('PROFILE_UPDATE_SUCCESS') });
    } catch (error: any) {
      console.error('Name save error:', error);
      // U9: show error toast so user knows the save failed
      Toast.fire({ icon: 'error', title: this.translate.instant('PROFILE_UPDATE_ERROR') });
    }
  }

  onThemeChange(theme: AppTheme): void {
    this.themeService.setTheme(theme);
  }

  onLanguageChange(language: string): void {
    this.selectedLanguage = language;
    this.translate.use(this.selectedLanguage);
    localStorage.setItem('selectedLanguage', this.selectedLanguage);
  }

  async refreshNotificationState(): Promise<void> {
    try {
      this.notificationState = await this.notificationService.getState();
      this.notificationError = '';
    } catch (error: any) {
      console.error('Notification state error:', error);
      await this.showNotificationError(this.translate.instant('NOTI_STATE_ERROR'));
    }
  }

  async enablePushNotifications(previousState = this.notificationState): Promise<void> {
    this.isNotificationBusy = true;
    this.notificationBusyTarget = 'master';
    this.notificationError = '';

    try {
      this.notificationState = await this.notificationService.enableNotifications();
      // No success toast: the switch itself shows the new state.
    } catch (error: any) {
      console.error('Notification enable error:', error);
      this.notificationState = { ...previousState };
      await this.showNotificationError(this.translateNotificationError(error, 'NOTI_ENABLE_ERROR'));
    } finally {
      this.isNotificationBusy = false;
      this.notificationBusyTarget = null;
    }
  }

  async disablePushNotifications(previousState = this.notificationState): Promise<void> {
    this.isNotificationBusy = true;
    this.notificationBusyTarget = 'master';
    this.notificationError = '';

    try {
      this.notificationState = await this.notificationService.disableNotifications();
      // No success toast: the switch itself shows the new state.
    } catch (error: any) {
      console.error('Notification disable error:', error);
      this.notificationState = { ...previousState };
      await this.showNotificationError(this.translateNotificationError(error, 'NOTI_DISABLE_ERROR'));
    } finally {
      this.isNotificationBusy = false;
      this.notificationBusyTarget = null;
    }
  }

  async onNotificationToggleChange(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const previousState = { ...this.notificationState };
    const enabled = input.checked;

    input.checked = previousState.enabled;

    if (!this.canChangeNotificationEnabled) {
      return;
    }

    await this.togglePushNotifications(enabled, previousState);
    input.checked = this.notificationState.enabled;
  }

  async togglePushNotifications(
    enabled: boolean,
    previousState = this.notificationState,
  ): Promise<void> {
    if (enabled) {
      await this.enablePushNotifications(previousState);
      return;
    }

    await this.disablePushNotifications(previousState);
  }

  async onAppLockToggleChange(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const enabled = input.checked;
    input.checked = this.appLock.enabled;
    if (this.isAppLockBusy) return;
    this.isAppLockBusy = true;
    try {
      const result = await this.appLock.setEnabled(enabled);
      if (result === 'no-device-lock') {
        await this.showNotificationError(this.translate.instant('APP_LOCK_NEEDS_SCREEN_LOCK'));
      }
    } finally {
      this.isAppLockBusy = false;
      input.checked = this.appLock.enabled;
    }
  }

  async onDebtReminderToggleChange(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const enabled = input.checked;
    input.checked = this.debtReminders.enabled;
    if (this.isDebtReminderBusy) return;
    this.isDebtReminderBusy = true;
    try {
      const saved = await this.debtReminders.setEnabled(enabled);
      if (!saved) await this.showNotificationError(this.translate.instant('NOTI_DENIED_HINT'));
    } finally {
      this.isDebtReminderBusy = false;
      input.checked = this.debtReminders.enabled;
    }
  }

  async onDailyReminderToggleChange(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const previousState = { ...this.notificationState };
    const enabled = input.checked;

    input.checked = previousState.dailyReminderEnabled;

    if (!this.canToggleDailyReminder) {
      return;
    }

    await this.setDailyReminder(enabled, previousState);
    input.checked = this.notificationState.dailyReminderEnabled;
  }

  async setDailyReminder(
    enabled: boolean,
    previousState = this.notificationState,
  ): Promise<void> {
    this.isNotificationBusy = true;
    this.notificationBusyTarget = 'daily';
    this.notificationError = '';

    try {
      this.notificationState = await this.notificationService.setDailyReminderEnabled(enabled);
      // No success toast: the switch itself shows the new state.
    } catch (error: any) {
      console.error('Daily reminder setting error:', error);
      this.notificationState = { ...previousState };
      await this.showNotificationError(this.translateNotificationError(error, 'NOTI_SETTINGS_ERROR'));
    } finally {
      this.isNotificationBusy = false;
      this.notificationBusyTarget = null;
    }
  }

  getNotificationPermissionLabel(): string {
    if (this.notificationState.enabled) {
      return this.translate.instant('NOTI_STATUS_ENABLED');
    }
    if (!this.notificationState.supported) {
      return this.translate.instant('NOTI_PERMISSION_UNSUPPORTED');
    }

    const permission = this.notificationState.permission;
    if (permission === 'denied') {
      return this.translate.instant('NOTI_PERMISSION_DENIED');
    }
    if (permission === 'unsupported') {
      return this.translate.instant('NOTI_PERMISSION_UNSUPPORTED');
    }
    return this.translate.instant('NOTI_STATUS_DISABLED');
  }

  private translateNotificationError(error: any, fallbackKey: string): string {
    const code = String(error?.code || '');
    const message = String(error?.message || '');
    if (message.startsWith('NOTIFICATION_')) {
      return this.translate.instant(message);
    }
    if (/invalid-vapid-key/i.test(code) || /invalid-vapid-key/i.test(message)) {
      return this.translate.instant('NOTIFICATION_VAPID_KEY_INVALID');
    }
    if (/permission[_ -]?denied/i.test(message)) {
      return this.translate.instant('NOTIFICATION_SETTINGS_PERMISSION_DENIED');
    }
    if (/push service/i.test(message)) {
      return this.translate.instant('NOTIFICATION_PUSH_SERVICE_UNAVAILABLE');
    }
    if (/token/i.test(code) || /token/i.test(message)) {
      return this.translate.instant('NOTIFICATION_TOKEN_FAILED');
    }
    return this.translate.instant(fallbackKey);
  }

  private async showNotificationError(message: string): Promise<void> {
    this.notificationError = message;
    await Swal.fire({
      icon: 'error',
      title: this.translate.instant('ERROR_TITLE'),
      text: message,
    });
  }

  onImageError(): void {
    this.imageLoadError = true;
  }

  async pickAvatar(): Promise<void> {
    if (!Capacitor.isNativePlatform()) {
      this.avatarFileInput.nativeElement.value = '';
      this.avatarFileInput.nativeElement.click();
      return;
    }

    const currentPhotoUrl = await firstValueFrom(this.userPhotoUrl$);
    const hasPhoto = !!currentPhotoUrl;

    const camSvg   = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg>`;
    const galSvg   = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 22H4a2 2 0 0 1-2-2V6"/><path d="m22 13-1.296-1.296a2.41 2.41 0 0 0-3.408 0L11 18"/><circle cx="12" cy="8" r="2"/><rect width="16" height="16" x="6" y="2" rx="2"/></svg>`;
    const trashSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/></svg>`;
    const camLabel    = this.translate.instant('VOUCHER_CAMERA');
    const galLabel    = this.translate.instant('VOUCHER_GALLERY');
    const removeLabel = this.translate.instant('AVATAR_REMOVE_LABEL');
    const cancelLabel = this.translate.instant('CANCEL_BUTTON') || 'Cancel';

    let photoChoice: 'camera' | 'gallery' | 'remove' | null = null;

    await Swal.fire({
      title: this.translate.instant('AVATAR_PICK_TITLE'),
      html: `
        <div class="swal-avatar-pick-row">
          <button type="button" id="swal-cam-btn" class="swal-avatar-pick-btn swal-avatar-pick-camera">
            <span class="swal-avatar-pick-icon">${camSvg}</span>
            <span class="swal-avatar-pick-label">${camLabel}</span>
          </button>
          <button type="button" id="swal-gal-btn" class="swal-avatar-pick-btn swal-avatar-pick-gallery">
            <span class="swal-avatar-pick-icon">${galSvg}</span>
            <span class="swal-avatar-pick-label">${galLabel}</span>
          </button>
        </div>
        ${hasPhoto ? `<button type="button" id="swal-remove-btn" class="swal-avatar-pick-remove"><span class="swal-avatar-remove-icon">${trashSvg}</span>${removeLabel}</button>` : ''}
        <button type="button" id="swal-cancel-btn" class="swal-avatar-pick-cancel">${cancelLabel}</button>
      `,
      showConfirmButton: false,
      showCancelButton: false,
      allowOutsideClick: true,
      customClass: { popup: 'swal-avatar-pick-popup' },
      didOpen: () => {
        document.getElementById('swal-cam-btn')?.addEventListener('click', () => {
          photoChoice = 'camera';
          Swal.close();
        });
        document.getElementById('swal-gal-btn')?.addEventListener('click', () => {
          photoChoice = 'gallery';
          Swal.close();
        });
        document.getElementById('swal-remove-btn')?.addEventListener('click', () => {
          photoChoice = 'remove';
          Swal.close();
        });
        document.getElementById('swal-cancel-btn')?.addEventListener('click', () => Swal.close());
      },
    });

    if (photoChoice === 'camera') {
      try {
        const perms = await Camera.requestPermissions({ permissions: ['camera'] });
        if (perms.camera === 'denied') {
          Toast.fire({ icon: 'error', title: this.translate.instant('PERMISSION_CAMERA_DENIED') });
          return;
        }
        const photo = await Camera.takePhoto({ quality: 85 });
        if (photo.webPath) {
          const response = await fetch(photo.webPath);
          const blob = await response.blob();
          const file = new File([blob], `avatar_${Date.now()}.jpg`, { type: 'image/jpeg' });
          this.pendingAvatarCropFile = file;
        }
      } catch (e: any) {
        if (!e?.message?.toLowerCase().includes('cancel')) {
          Toast.fire({ icon: 'error', title: this.translate.instant('AVATAR_UPLOAD_ERROR') });
        }
      }
    } else if (photoChoice === 'gallery') {
      this.avatarFileInput.nativeElement.value = '';
      this.avatarFileInput.nativeElement.click();
    } else if (photoChoice === 'remove') {
      await this.removeAvatar();
    }
  }

  async removeAvatar(): Promise<void> {
    const currentUser = await firstValueFrom(this.authService.currentUser$);
    if (!currentUser) return;

    this.isUploadingAvatar = true;
    try {
      const oldPhotoUrl = await firstValueFrom(this.userPhotoUrl$);
      await updateProfile(currentUser, { photoURL: null });
      await this.userDataService.updateUserProfile(currentUser.uid, { photoURL: null });
      this.photoUrlOverride.next('');
      // Free the Cloudinary asset too (no-op for Google account photos) —
      // best-effort, after the profile record no longer references it.
      void this.imageUploadService.deleteImages([
        this.imageUploadService.publicIdFromUrl(oldPhotoUrl),
      ]);
      Toast.fire({ icon: 'success', title: this.translate.instant('AVATAR_REMOVE_SUCCESS') });
    } catch (e) {
      console.error('Avatar remove error:', e);
      Toast.fire({ icon: 'error', title: this.translate.instant('AVATAR_UPLOAD_ERROR') });
    } finally {
      this.isUploadingAvatar = false;
    }
  }

  // Picked photo (camera or gallery) → 1:1 cropper first; upload on confirm.
  pendingAvatarCropFile: File | null = null;

  onAvatarFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.pendingAvatarCropFile = file;
  }

  onAvatarCropCancelled(): void {
    this.pendingAvatarCropFile = null;
  }

  async onAvatarCropped(file: File): Promise<void> {
    this.pendingAvatarCropFile = null;
    await this.uploadAvatar(file);
  }

  async uploadAvatar(file: File): Promise<void> {
    const currentUser = await firstValueFrom(this.authService.currentUser$);
    if (!currentUser) return;

    const profile = await firstValueFrom(this.userDataService.getUserProfile(currentUser.uid));
    const lastUpload = profile?.lastAvatarUploadAt ?? null;
    if (lastUpload && Date.now() - lastUpload < 24 * 60 * 60 * 1000) {
      const remainingMs = 24 * 60 * 60 * 1000 - (Date.now() - lastUpload);
      const remainingHours = Math.ceil(remainingMs / (60 * 60 * 1000));
      Toast.fire({ icon: 'warning', title: this.translate.instant('AVATAR_RATE_LIMIT_ERROR', { hours: remainingHours }) });
      return;
    }

    this.isUploadingAvatar = true;
    try {
      const compressed = await this.compressAvatarImage(file);
      const { cloudName, uploadPreset } = environment.cloudinary;
      const formData = new FormData();
      formData.append('file', compressed);
      formData.append('upload_preset', uploadPreset);
      formData.append('folder', `profiles/${currentUser.uid}`);

      const resp = await firstValueFrom(
        this.http.post<{ secure_url: string }>(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, formData)
      );

      await updateProfile(currentUser, { photoURL: resp.secure_url });
      await this.userDataService.updateUserProfile(currentUser.uid, {
        photoURL: resp.secure_url,
        lastAvatarUploadAt: Date.now(),
      });

      // The replaced photo is now unreferenced — free its Cloudinary asset
      // (no-op for Google account photos). Best-effort.
      const oldPublicId = this.imageUploadService.publicIdFromUrl(profile?.photoURL);
      const newPublicId = this.imageUploadService.publicIdFromUrl(resp.secure_url);
      if (oldPublicId && oldPublicId !== newPublicId) {
        void this.imageUploadService.deleteImages([oldPublicId]);
      }

      this.photoUrlOverride.next(resp.secure_url);
      Toast.fire({ icon: 'success', title: this.translate.instant('AVATAR_UPLOAD_SUCCESS') });
    } catch (e: any) {
      console.error('Avatar upload error:', e);
      Toast.fire({ icon: 'error', title: this.translate.instant('AVATAR_UPLOAD_ERROR') });
    } finally {
      this.isUploadingAvatar = false;
    }
  }

  private compressAvatarImage(file: File): Promise<File> {
    return new Promise((resolve) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        const maxSize = 400;
        const ratio = Math.min(maxSize / img.width, maxSize / img.height, 1);
        const w = Math.round(img.width * ratio);
        const h = Math.round(img.height * ratio);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d')!.drawImage(img, 0, 0, w, h);
        // U7: guard null blob (can occur under memory pressure or tainted canvas)
        canvas.toBlob(
          (blob) => resolve(blob ? new File([blob], file.name, { type: 'image/jpeg' }) : file),
          'image/jpeg', 0.85
        );
      };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
      img.src = url;
    });
  }

  async onSubmit(): Promise<void> {
    if (this.userProfileForm.valid && this.userProfileForm.dirty) {
      const currentUser = await firstValueFrom(this.authService.currentUser$);
      if (currentUser && currentUser.uid) {
        const formValues = this.userProfileForm.getRawValue();
        const isCustom = this.customBudgetPeriods.some(p => p.id === formValues.budgetPeriod);
        const isGroup = this.accountType === 'group' && !!this.groupId;
        const budgetFields = {
          budgetPeriod: isCustom ? 'custom' as const : formValues.budgetPeriod,
          budgetStartDate: isCustom ? formValues.budgetStartDate : null,
          budgetEndDate: isCustom ? formValues.budgetEndDate : null,
          selectedBudgetPeriodId: isCustom ? formValues.budgetPeriod : null,
        };

        const trimmedDisplayName = (formValues.displayName || '').trim();
        // Currency/budget-period fields are space-specific — see
        // autoSaveField's comment for why a group member's change must not
        // also land on their personal user profile. displayName is
        // genuinely user-level, so it's always included.
        const userProfileData: Partial<UserProfile> = {
          displayName: trimmedDisplayName,
        };
        if (!isGroup) Object.assign(userProfileData, budgetFields, { currency: formValues.currency });

        try {
          if (currentUser.displayName !== trimmedDisplayName) {
            await updateProfile(currentUser, { displayName: trimmedDisplayName });
          }
          await this.userDataService.updateUserProfile(currentUser.uid, userProfileData);

          if (this.canEditSettings && isGroup) {
            await this.dataManager.updateGroupSettings(this.groupId!, {
              currency: formValues.currency,
              ...budgetFields,
            });
          }

          Toast.fire({ icon: 'success', title: this.translate.instant('PROFILE_UPDATE_SUCCESS') });
          this.userProfileForm.markAsPristine();

        } catch (error: any) {
          console.error('Error updating profile:', error);
          Swal.fire({ icon: 'error', title: this.translate.instant('ERROR_TITLE'), text: error.message || this.translate.instant('PROFILE_UPDATE_ERROR') });
        }
      } else {
        Swal.fire({ icon: 'error', title: this.translate.instant('ERROR_TITLE'), text: this.translate.instant('AUTH_ERROR_PROFILE_UPDATE') });
      }
    } else if (this.userProfileForm.invalid) {
      Swal.fire({ icon: 'error', title: this.translate.instant('ERROR_TITLE'), text: this.translate.instant('INVALID_FORM_PROFILE') });
    }
  }

  openBudgetPeriodModal(): void {
    if (!this.canEditSettings) {
      return;
    }
    if (this.customBudgetPeriods.length >= 10) {
      Swal.fire({ icon: 'error', title: this.translate.instant('ERROR_TITLE'), text: this.translate.instant('CUSTOM_BUDGET_PERIOD_LIMIT_REACHED') });
      return;
    }
    const sixMonthsAgo = new Date();
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);
    const sixMonthsHence = new Date();
    sixMonthsHence.setMonth(sixMonthsHence.getMonth() + 6);
    this.budgetPeriodForm.reset({
      name: '',
      startDate: toLocalDateKey(sixMonthsAgo),
      endDate: toLocalDateKey(sixMonthsHence),
    });
    this.isBudgetPeriodModalOpen = true;
    document.body.classList.add('prof-bp-modal-open');
    focusAfterOpen(() => document.getElementById('bp-name'));
  }

  closeBudgetPeriodModal(): void {
    this.isBudgetPeriodModalOpen = false;
    document.body.classList.remove('prof-bp-modal-open');
    this.budgetPeriodForm.reset();
  }

  saveBudgetPeriod(): void {
    if (this.budgetPeriodForm.invalid) return;
    const v = this.budgetPeriodForm.value;
    this.closeBudgetPeriodModal();
    void this.onPeriodSaved({ ...v, name: (v.name || '').trim() });
  }

  async onPeriodSaved(period: { name: string, startDate: string, endDate: string }): Promise<void> {
    if (!this.canEditSettings) return;
    const currentUser = await firstValueFrom(this.authService.currentUser$);
    if (!currentUser) return;
    try {
      const newPeriodRef = await this.customBudgetPeriodService.addCustomBudgetPeriod(currentUser.uid, period, this.spaceId);

      // emitEvent: false — customBudgetPeriods ထဲ မရောက်သေးလို့ autoSave ကို prevent လုပ်မယ်
      this.userProfileForm.get('budgetPeriod')?.setValue(newPeriodRef.key, { emitEvent: false });
      this.userProfileForm.get('budgetStartDate')?.setValue(period.startDate, { emitEvent: false });
      this.userProfileForm.get('budgetEndDate')?.setValue(period.endDate, { emitEvent: false });
      this.showCustomDateRange = true;
      this.syncSettingsControlState();

      const formValues = this.userProfileForm.getRawValue();
      const isGroup = this.canEditSettings && this.accountType === 'group' && !!this.groupId;
      const budgetFields = {
        budgetPeriod: 'custom' as const,
        budgetStartDate: period.startDate,
        budgetEndDate: period.endDate,
        selectedBudgetPeriodId: newPeriodRef.key,
      };

      // See autoSaveField's comment — currency is space-specific and must
      // not be written to the personal profile for a group member.
      const userProfileData: Partial<UserProfile> = {};
      if (!isGroup) Object.assign(userProfileData, budgetFields, { currency: formValues.currency });
      if (Object.keys(userProfileData).length > 0) {
        await this.userDataService.updateUserProfile(currentUser.uid, userProfileData);
      }

      if (isGroup) {
        await this.dataManager.updateGroupSettings(this.groupId!, {
          currency: formValues.currency,
          ...budgetFields,
        });
      }

      Toast.fire({ icon: 'success', title: this.translate.instant('CUSTOM_BUDGET_PERIOD_SAVE_SUCCESS') });
    } catch (error) {
      Swal.fire({ icon: 'error', title: this.translate.instant('ERROR_TITLE'), text: this.translate.instant('CUSTOM_BUDGET_PERIOD_SAVE_ERROR') });
      console.error('Error saving custom budget period:', error);
    }
  }

  async deleteCustomPeriod(periodId: string | undefined, event: Event): Promise<void> {
    event.stopPropagation();
    if (!this.canEditSettings) return;
    if (!periodId) return;

    const currentUser = await firstValueFrom(this.authService.currentUser$);
    if (currentUser) {
      // Use the active-space profile: in a group space the selected period
      // lives on the space, not on the user's personal profile. Checking the
      // personal profile let the group's active period be deleted, leaving the
      // space on 'custom' with orphaned start/end dates.
      const userProfile = await firstValueFrom(this.authService.userProfile$);
      if (userProfile && userProfile.selectedBudgetPeriodId === periodId) {
        Swal.fire({ icon: 'error', title: this.translate.instant('ERROR_TITLE'), text: this.translate.instant('DELETE_ACTIVE_BUDGET_PERIOD_ERROR') });
        return;
      }
    }

    const translations = await firstValueFrom(this.translate.get(['CONFIRM_DELETE_TITLE', 'CONFIRM_DELETE_BUDGET_PERIOD', 'DELETE_BUTTON', 'CANCEL_BUTTON']));

    Swal.fire({
      title: translations['CONFIRM_DELETE_TITLE'],
      text: translations['CONFIRM_DELETE_BUDGET_PERIOD'],
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: translations['DELETE_BUTTON'],
      cancelButtonText: translations['CANCEL_BUTTON'],
      reverseButtons: true
    }).then(async (result) => {
      if (result.isConfirmed) {
        if (currentUser) {
          try {
            await this.customBudgetPeriodService.deleteCustomBudgetPeriod(currentUser.uid, periodId, this.spaceId);
            if (this.userProfileForm.get('budgetPeriod')?.value === periodId) {
              this.userProfileForm.get('budgetPeriod')?.setValue(null);
            }
            Toast.fire({ icon: 'success', title: this.translate.instant('CUSTOM_BUDGET_PERIOD_DELETE_SUCCESS') });
          } catch (error) {
            Swal.fire({ icon: 'error', title: this.translate.instant('ERROR_TITLE'), text: this.translate.instant('CUSTOM_BUDGET_PERIOD_DELETE_ERROR') });
            console.error('Error deleting custom budget period:', error);
          }
        }
      }
    });
  }

  toggleCustomBudgetList(): void {
    this.isCustomBudgetListCollapsed = !this.isCustomBudgetListCollapsed;
  }

  // ── Change Password (bottom-sheet modal — same pattern as Add
  //    Expense/Budget/Income's exp-add-modal-*/bgt-add-modal-*) ──
  openChangePasswordModal(): void {
    if (!this.isPasswordAccount || this.isChangingPassword) return;
    this.changePasswordForm.reset();
    this.showCurrentPassword = false;
    this.showNewPassword = false;
    this.showConfirmPassword = false;
    this.isChangePasswordModalOpen = true;
    document.body.classList.add('prof-pw-modal-open');
  }

  closeChangePasswordModal(): void {
    if (this.isChangingPassword) return;
    this.isChangePasswordModalOpen = false;
    document.body.classList.remove('prof-pw-modal-open');
    // Don't keep typed passwords around in a hidden form.
    this.changePasswordForm.reset();
    this.showCurrentPassword = false;
    this.showNewPassword = false;
    this.showConfirmPassword = false;
  }

  toggleCurrentPasswordVisibility(): void {
    this.showCurrentPassword = !this.showCurrentPassword;
  }

  toggleNewPasswordVisibility(): void {
    this.showNewPassword = !this.showNewPassword;
  }

  toggleConfirmPasswordVisibility(): void {
    this.showConfirmPassword = !this.showConfirmPassword;
  }

  // Live checklist for the new-password field, mirroring the Firebase
  // Console password policy — same getters as login.ts's register mode.
  get newPasswordValue(): string {
    return this.changePasswordForm.get('newPassword')?.value || '';
  }

  get pwHasMinLength(): boolean {
    return this.newPasswordValue.length >= 8;
  }

  get pwHasUppercase(): boolean {
    return /[A-Z]/.test(this.newPasswordValue);
  }

  get pwHasLowercase(): boolean {
    return /[a-z]/.test(this.newPasswordValue);
  }

  get pwHasNumber(): boolean {
    return /[0-9]/.test(this.newPasswordValue);
  }

  get pwHasSpecialChar(): boolean {
    return /[^A-Za-z0-9]/.test(this.newPasswordValue);
  }

  async submitChangePassword(): Promise<void> {
    this.changePasswordForm.markAllAsTouched();
    if (this.changePasswordForm.invalid || this.isChangingPassword) return;

    const { currentPassword, newPassword } = this.changePasswordForm.value;
    this.isChangingPassword = true;
    try {
      await this.authService.changePassword(currentPassword, newPassword);
      // Reset before closeChangePasswordModal(): it guards against closing
      // while isChangingPassword is true (so a backdrop/X click can't
      // dismiss mid-submit) — that guard would otherwise also block this
      // same-flow close, since the finally below hasn't run yet.
      this.isChangingPassword = false;
      this.closeChangePasswordModal();
      Toast.fire({ icon: 'success', title: this.translate.instant('CHANGE_PASSWORD_SUCCESS') });
    } catch (error: any) {
      Toast.fire({ icon: 'error', title: error?.message || this.translate.instant('CHANGE_PASSWORD_ERROR') });
    } finally {
      this.isChangingPassword = false;
    }
  }

  async deleteAccount(): Promise<void> {
    const currentUser = await firstValueFrom(this.authService.currentUser$);
    if (!currentUser) return;

    const providerId = currentUser.providerData[0]?.providerId;

    // Step 1: Require typing DELETE to confirm
    const confirmResult = await Swal.fire({
      position: 'top',
      title: this.translate.instant('DELETE_ACCOUNT_CONFIRM_TITLE'),
      html: `<p style="font-size:0.9rem;color:var(--text-sub)">${this.translate.instant('DELETE_ACCOUNT_CONFIRM_TEXT')}</p>
             <p style="font-size:0.8rem;margin-top:0.75rem;opacity:0.65">${this.translate.instant('DELETE_ACCOUNT_TYPE_TO_CONFIRM')}</p>`,
      input: 'text',
      inputPlaceholder: 'DELETE',
      inputAttributes: { autocomplete: 'off', style: 'text-align:center' },
      // Don't pop the keyboard open: let the user read the warning first.
      inputAutoFocus: false,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: this.translate.instant('DELETE_ACCOUNT_BUTTON'),
      cancelButtonText: this.translate.instant('CANCEL_BUTTON'),
      confirmButtonColor: '#f87171',
      preConfirm: (value: string) => {
        if (value !== 'DELETE') {
          Swal.showValidationMessage(this.translate.instant('DELETE_ACCOUNT_TYPE_MISMATCH'));
          return false;
        }
        return true;
      },
    });

    if (!confirmResult.isConfirmed) return;

    // Step 2: If email/password user, ask for password
    let password: string | undefined;
    if (providerId === 'password') {
      const passResult = await Swal.fire({
        position: 'top',
        title: this.translate.instant('DELETE_ACCOUNT_PASSWORD_TITLE'),
        input: 'password',
        inputPlaceholder: this.translate.instant('DELETE_ACCOUNT_PASSWORD_PLACEHOLDER'),
        inputAutoFocus: false,
        showCancelButton: true,
        confirmButtonText: this.translate.instant('DELETE_ACCOUNT_BUTTON'),
        cancelButtonText: this.translate.instant('CANCEL_BUTTON'),
        confirmButtonColor: '#f87171',
        preConfirm: (value: string) => {
          if (!value) {
            Swal.showValidationMessage(this.translate.instant('ERROR_PASSWORD_REQUIRED'));
            return false;
          }
          return value;
        },
      });
      if (!passResult.isConfirmed) return;
      password = passResult.value;
    }

    // Step 3: Execute deletion
    this.isDeletingAccount = true;
    try {
      await this.authService.deleteAccount(password);
    } catch (error: any) {
      this.isDeletingAccount = false;
      const msg: string = error?.message || '';
      if (msg.startsWith('HAS_MEMBERS:')) {
        const groupName = msg.replace('HAS_MEMBERS:', '');
        Swal.fire({
          icon: 'error',
          title: this.translate.instant('ERROR_TITLE'),
          text: this.translate.instant('DELETE_ACCOUNT_HAS_MEMBERS_ERROR', { groupName }),
        });
      } else {
        Swal.fire({
          icon: 'error',
          title: this.translate.instant('ERROR_TITLE'),
          text: this.translate.instant('DELETE_ACCOUNT_ERROR'),
        });
      }
    }
  }
}
