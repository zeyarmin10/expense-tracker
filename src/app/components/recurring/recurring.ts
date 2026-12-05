import {
  ChangeDetectionStrategy, ChangeDetectorRef, Component, HostListener, OnDestroy, inject,
} from '@angular/core';
import { AsyncPipe, NgFor, NgIf, NgSwitch, NgSwitchCase, NgSwitchDefault, NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import {
  ArrowDownLeft, ArrowLeft, ArrowUpRight, BellRing, CalendarClock, Check, ChevronRight, LucideAngularModule, Pause,
  Pencil, Play, Repeat, Save, SkipForward, Trash2, Wallet as WalletIcon, X, Zap,
} from 'lucide-angular';
import Swal from 'sweetalert2';
import { Subscription, combineLatest } from 'rxjs';
import { map, startWith } from 'rxjs/operators';
import { AuthService } from '../../services/auth';
import { FormatService } from '../../services/format.service';
import { createAppToast } from '../../services/toast';
import { isPersonalContext } from '../../services/user-data';
import {
  RecurringFrequency, RecurringKind, RecurringMode, RecurringRule, RecurringService,
} from '../../services/recurring.service';
import { DEFAULT_WALLET_ID, Wallet, WalletService } from '../../services/wallet.service';
import { SwipeToCloseDirective } from '../../directives/swipe-to-close.directive';
import { BrandLoaderComponent } from '../common/brand-loader/brand-loader.component';
import { WalletPickerComponent } from '../common/wallet-picker/wallet-picker.component';
import { InlineCalendarComponent } from '../common/inline-calendar/inline-calendar.component';
import { describeRepeat } from '../common/repeat-picker/repeat-picker.component';
import { toAsciiDigits } from '../../utils/local-digits';

const Toast = createAppToast();

type SheetMode = 'detail' | 'edit' | 'confirm';

export interface RecurringView extends RecurringRule {
  /** "Every month on day 5" */
  summary: string;
  /** A 'confirm' rule whose date has come: waiting for Add / Skip. */
  waiting: boolean;
  walletName: string;
}

interface RecurringViewModel {
  expense: RecurringView[];
  income: RecurringView[];
  /** Monthly equivalent of the active rules (weekly × 52 / 12, yearly / 12). */
  monthlyOut: number;
  monthlyIn: number;
  currency: string;
  today: string;
}

/** Roughly what a rule costs or brings in per month, for the hero totals. */
function monthlyEquivalent(rule: RecurringRule): number {
  if (rule.frequency === 'weekly') return (rule.amount * 52) / 12;
  if (rule.frequency === 'yearly') return rule.amount / 12;
  return rule.amount;
}

/**
 * The repeating expenses and income of the personal space. Rules are made
 * from the Expense / Income forms ("Repeat"); this page lists them and lets
 * the user change the amount, schedule, mode and next date, pause or delete.
 */
@Component({
  selector: 'app-recurring',
  standalone: true,
  imports: [
    NgIf, NgFor, NgSwitch, NgSwitchCase, NgSwitchDefault, NgTemplateOutlet, AsyncPipe, FormsModule, TranslateModule, LucideAngularModule,
    SwipeToCloseDirective, BrandLoaderComponent, WalletPickerComponent, InlineCalendarComponent,
  ],
  templateUrl: './recurring.html',
  // debts.css first: its hero pills and rows are reused; wallets.css holds
  // the sheet and form styles and must load after it (same as the Debts page).
  styleUrls: ['../debts/debts.css', './recurring.css', '../wallets/wallets.css', '../expense/expense.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RecurringComponent implements OnDestroy {
  private recurringService = inject(RecurringService);
  private walletService = inject(WalletService);
  private authService = inject(AuthService);
  private translate = inject(TranslateService);
  private cdr = inject(ChangeDetectorRef);
  private route = inject(ActivatedRoute);
  formatService = inject(FormatService);

  readonly iconRepeat = Repeat;
  readonly iconX = X;
  readonly iconSave = Save;
  readonly iconEdit = Pencil;
  readonly iconDelete = Trash2;
  readonly iconCheck = Check;
  readonly iconSkip = SkipForward;
  readonly iconPause = Pause;
  readonly iconPlay = Play;
  readonly iconChevronRight = ChevronRight;
  readonly iconNext = CalendarClock;
  readonly iconBack = ArrowLeft;
  readonly iconIn = ArrowDownLeft;
  readonly iconOut = ArrowUpRight;
  readonly iconAuto = Zap;
  readonly iconAsk = BellRing;
  readonly iconWallet = WalletIcon;
  readonly frequencies: RecurringFrequency[] = ['weekly', 'monthly', 'yearly'];

  readonly isPersonal$ = this.authService.userProfile$.pipe(map(p => isPersonalContext(p)));

  vm: RecurringViewModel | null = null;
  isLoading = true;
  tab: RecurringKind = 'expense';
  showPaused = false;

  // Sheet
  sheetMode: SheetMode | null = null;
  private sheetHistoryActive = false;
  isSaving = false;
  detail: RecurringView | null = null;

  // Edit form
  title = '';
  amountDisplay = '';
  amountValue = 0;
  frequency: RecurringFrequency = 'monthly';
  mode: RecurringMode = 'auto';
  nextDate = '';
  walletId = DEFAULT_WALLET_ID;
  isPickingDate = false;

  private pendingDetailId: string | null = null;
  private subs = new Subscription();

  constructor() {
    // The dashboard card links here with ?rule=<id>.
    this.subs.add(this.route.queryParamMap.subscribe(params => {
      this.pendingDetailId = params.get('rule');
      if (this.vm) this.openPendingDetail();
    }));
    this.subs.add(combineLatest([
      this.recurringService.rules$,
      this.recurringService.todayKey$,
      this.walletService.wallets$.pipe(startWith([] as Wallet[])),
      this.authService.userProfile$,
      // The summaries are sentences in the app language.
      this.translate.onLangChange.pipe(startWith(null)),
    ]).subscribe(([rules, today, wallets, profile]) => {
      const walletNames = new Map(wallets.map(w => [w.id, w.name]));
      const views = rules.map(rule => this.toView(rule, today, walletNames));
      const active = views.filter(v => v.active);
      const sum = (kind: RecurringKind) => active
        .filter(v => v.kind === kind)
        .reduce((total, v) => total + monthlyEquivalent(v), 0);
      this.vm = {
        expense: views.filter(v => v.kind === 'expense'),
        income: views.filter(v => v.kind === 'income'),
        monthlyOut: Math.round(sum('expense')),
        monthlyIn: Math.round(sum('income')),
        currency: profile?.currency || 'MMK',
        today,
      };
      this.isLoading = false;
      this.openPendingDetail();
      if (this.detail) {
        const fresh = views.find(v => v.id === this.detail!.id) || null;
        if (fresh) this.detail = fresh;
        // Deleted (here or on another device) while its sheet was open.
        else if (this.sheetMode) this.closeSheet();
      }
      this.cdr.markForCheck();
    }));
  }

  ngOnDestroy(): void {
    this.subs.unsubscribe();
    document.body.classList.remove('wal-sheet-modal-open');
  }

  private toView(rule: RecurringRule, today: string, walletNames: Map<string, string>): RecurringView {
    const walletId = rule.walletId || DEFAULT_WALLET_ID;
    return {
      ...rule,
      summary: describeRepeat(rule.frequency, rule.startDate, this.translate, this.formatService),
      waiting: rule.active && rule.mode === 'confirm' && rule.nextDate <= today,
      walletName: walletNames.get(walletId) || (walletId === DEFAULT_WALLET_ID ? this.translate.instant('WALLET_DEFAULT_CASH') : ''),
    };
  }

  private openPendingDetail(): void {
    if (!this.pendingDetailId || !this.vm) return;
    const target = [...this.vm.expense, ...this.vm.income].find(v => v.id === this.pendingDetailId);
    this.pendingDetailId = null;
    if (!target) return;
    this.tab = target.kind;
    this.openDetail(target);
  }

  // ── List ──

  get tabRules(): RecurringView[] {
    return (this.tab === 'expense' ? this.vm?.expense : this.vm?.income) || [];
  }

  get activeRules(): RecurringView[] {
    return this.tabRules.filter(r => r.active);
  }

  get pausedRules(): RecurringView[] {
    return this.tabRules.filter(r => !r.active);
  }

  setTab(tab: RecurringKind): void {
    this.tab = tab;
    this.showPaused = false;
  }

  displayTitle(r: RecurringRule): string {
    return r.title || r.category || this.translate.instant(r.kind === 'expense' ? 'EXPENSE' : 'NAV_INCOME');
  }

  frequencyKey(f: RecurringFrequency): string {
    return `RECURRING_FREQ_${f.toUpperCase()}`;
  }

  trackById(_: number, r: { id: string }): string {
    return r.id;
  }

  // ── Sheet open/close (history-backed so Android Back closes it) ──

  private openSheet(mode: SheetMode): void {
    if (!this.sheetMode) {
      this.sheetHistoryActive = true;
      history.pushState(null, '');
      document.body.classList.add('wal-sheet-modal-open');
    }
    this.sheetMode = mode;
    this.cdr.markForCheck();
  }

  closeSheet(): void {
    const shouldPop = this.sheetHistoryActive;
    this.sheetHistoryActive = false;
    this.reallyCloseSheet();
    if (shouldPop) history.back();
  }

  private reallyCloseSheet(): void {
    this.sheetMode = null;
    this.isPickingDate = false;
    document.body.classList.remove('wal-sheet-modal-open');
    this.resetForm();
    this.detail = null;
    this.isSaving = false;
    this.cdr.markForCheck();
  }

  /** The edit and confirm sheets step back to the rule; the calendar back to the form. */
  backFromSubSheet(): void {
    if (this.isPickingDate) {
      this.isPickingDate = false;
      this.cdr.markForCheck();
      return;
    }
    if (this.detail && this.sheetMode !== 'detail') {
      this.resetForm();
      this.sheetMode = 'detail';
      this.cdr.markForCheck();
      return;
    }
    this.closeSheet();
  }

  @HostListener('window:popstate')
  onPopState(): void {
    if (!this.sheetMode) return;
    if (this.isPickingDate || this.sheetMode !== 'detail') {
      // Back steps out of the calendar / sub-sheet only; re-arm the sheet's history entry.
      history.pushState(null, '');
      this.backFromSubSheet();
      return;
    }
    this.sheetHistoryActive = false;
    this.reallyCloseSheet();
  }

  openDetail(r: RecurringView): void {
    this.detail = r;
    this.openSheet('detail');
  }

  // ── Edit ──

  openEdit(): void {
    const r = this.detail;
    if (!r) return;
    this.title = r.title || '';
    this.amountValue = r.amount;
    this.amountDisplay = this.formatWithCommas(r.amount);
    this.frequency = r.frequency;
    this.mode = r.mode;
    this.nextDate = r.nextDate;
    this.walletId = r.walletId || DEFAULT_WALLET_ID;
    this.sheetMode = 'edit';
    this.cdr.markForCheck();
  }

  onAmountInput(event: Event): void {
    const { display, value } = this.parseAmountInput(event);
    this.amountDisplay = display;
    this.amountValue = value;
  }

  get editValid(): boolean {
    return this.amountValue > 0 && !!this.nextDate;
  }

  /** Earliest next date: today, or the date already waiting (it may be in the past). */
  get nextDateMin(): string {
    const today = this.vm?.today || '';
    const current = this.detail?.nextDate || today;
    return current < today ? current : today;
  }

  /** What the edited schedule will read like, anchored on the chosen next date. */
  get editSummary(): string {
    const r = this.detail;
    if (!r || !this.nextDate) return '';
    // A new frequency or next date restarts the pattern from the next date
    // (see RecurringService.updateRule); otherwise it keeps its anchor.
    const restarts = this.frequency !== r.frequency || this.nextDate !== r.nextDate;
    return describeRepeat(this.frequency, restarts ? this.nextDate : r.startDate, this.translate, this.formatService);
  }

  onNextDatePicked(date: string): void {
    this.nextDate = date;
    this.isPickingDate = false;
    this.cdr.markForCheck();
  }

  async saveEdit(): Promise<void> {
    const r = this.detail;
    if (!r || !this.editValid || this.isSaving) return;
    const changes: Parameters<RecurringService['updateRule']>[1] = {};
    if (this.title.trim() !== (r.title || '')) changes.title = this.title.trim();
    if (this.amountValue !== r.amount) changes.amount = this.amountValue;
    if (this.frequency !== r.frequency) changes.frequency = this.frequency;
    if (this.mode !== r.mode) changes.mode = this.mode;
    if (this.nextDate !== r.nextDate) changes.nextDate = this.nextDate;
    if (this.walletId !== (r.walletId || DEFAULT_WALLET_ID)) changes.walletId = this.walletId;
    if (!Object.keys(changes).length) {
      Toast.fire({ icon: 'info', title: this.translate.instant('NO_CHANGES_MADE') });
      this.backFromSubSheet();
      return;
    }
    await this.run(() => this.recurringService.updateRule(r, changes), 'RECURRING_UPDATED', () => this.backFromSubSheet());
  }

  // ── Occurrence actions ──

  openConfirm(): void {
    const r = this.detail;
    if (!r) return;
    this.amountValue = r.amount;
    this.amountDisplay = this.formatWithCommas(r.amount);
    this.sheetMode = 'confirm';
    this.cdr.markForCheck();
  }

  async confirmOccurrence(): Promise<void> {
    const r = this.detail;
    if (!r || this.amountValue <= 0 || this.isSaving) return;
    const key = r.kind === 'expense' ? 'RECURRING_ADDED_EXPENSE' : 'RECURRING_ADDED_INCOME';
    await this.run(() => this.recurringService.confirm(r, this.amountValue), key, () => this.backFromSubSheet());
  }

  async skipOccurrence(): Promise<void> {
    const r = this.detail;
    if (!r || this.isSaving) return;
    await this.run(() => this.recurringService.skip(r), 'RECURRING_SKIPPED');
  }

  async togglePause(): Promise<void> {
    const r = this.detail;
    if (!r || this.isSaving) return;
    await this.run(() => this.recurringService.setActive(r, !r.active), r.active ? 'RECURRING_PAUSED' : 'RECURRING_RESUMED');
  }

  async deleteRule(): Promise<void> {
    const r = this.detail;
    if (!r) return;
    const result = await Swal.fire({
      title: this.translate.instant('RECURRING_DELETE_TITLE'),
      text: this.translate.instant('RECURRING_DELETE_CONFIRM', { title: this.displayTitle(r) }),
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: this.translate.instant('DELETE_BUTTON'),
      cancelButtonText: this.translate.instant('CANCEL_BUTTON'),
      reverseButtons: true,
    });
    if (!result.isConfirmed) return;
    await this.run(() => this.recurringService.deleteRule(r.id), 'RECURRING_DELETED', () => this.closeSheet());
  }

  private async run(task: () => Promise<void>, successKey: string, after?: () => void): Promise<void> {
    this.isSaving = true;
    this.cdr.markForCheck();
    try {
      await task();
      Toast.fire({ icon: 'success', title: this.translate.instant(successKey) });
      this.isSaving = false;
      after?.();
    } catch {
      Toast.fire({ icon: 'error', title: this.translate.instant('WALLET_SAVE_ERROR') });
      this.isSaving = false;
    }
    this.cdr.markForCheck();
  }

  private resetForm(): void {
    this.title = '';
    this.amountDisplay = '';
    this.amountValue = 0;
    this.frequency = 'monthly';
    this.mode = 'auto';
    this.nextDate = '';
    this.walletId = DEFAULT_WALLET_ID;
    this.isPickingDate = false;
  }

  // ── Amount input ──

  private parseAmountInput(event: Event): { display: string; value: number } {
    const input = event.target as HTMLInputElement;
    let raw = toAsciiDigits(input.value).replace(/[^\d.]/g, '');
    const parts = raw.split('.');
    if (parts.length > 2) raw = parts[0] + '.' + parts.slice(1).join('');
    const intPart = (raw.split('.')[0] || '').replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const decPart = raw.includes('.') ? '.' + (raw.split('.')[1] || '').slice(0, 2) : '';
    const display = intPart + decPart;
    input.value = display;
    const parsed = parseFloat(raw);
    return { display, value: Number.isNaN(parsed) ? 0 : parsed };
  }

  private formatWithCommas(value: number): string {
    const [i, d] = String(value).split('.');
    return i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (d ? '.' + d : '');
  }
}
