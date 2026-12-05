import {
  ChangeDetectionStrategy, ChangeDetectorRef, Component, HostListener, OnDestroy, inject,
} from '@angular/core';
import { AsyncPipe, NgFor, NgIf, NgSwitch, NgSwitchCase, NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import {
  ArrowDownLeft, ArrowLeft, ArrowUpRight, CalendarClock, CalendarDays, Check, ChevronRight, HandCoins,
  LucideAngularModule, Pencil, Plus, Save, Trash2, X,
} from 'lucide-angular';
import Swal from 'sweetalert2';
import { Subscription, combineLatest } from 'rxjs';
import { map } from 'rxjs/operators';
import { AuthService } from '../../services/auth';
import { FormatService } from '../../services/format.service';
import { createAppToast } from '../../services/toast';
import { isPersonalContext } from '../../services/user-data';
import { DebtDirection, DebtService, DebtView, localDateKey } from '../../services/debt.service';
import { DEFAULT_WALLET_ID, WalletService } from '../../services/wallet.service';
import { DebtReminderService } from '../../services/debt-reminder.service';
import { SwipeToCloseDirective } from '../../directives/swipe-to-close.directive';
import { BrandLoaderComponent } from '../common/brand-loader/brand-loader.component';
import { WalletPickerComponent } from '../common/wallet-picker/wallet-picker.component';
import { InlineCalendarComponent } from '../common/inline-calendar/inline-calendar.component';
import { toAsciiDigits } from '../../utils/local-digits';

const Toast = createAppToast();

type SheetMode = 'debt' | 'detail' | 'payment';

interface DebtsViewModel {
  all: DebtView[];
  lent: DebtView[];
  borrowed: DebtView[];
  owedToMe: number;
  iOwe: number;
  currency: string;
}

@Component({
  selector: 'app-debts',
  standalone: true,
  imports: [
    NgIf, NgFor, NgSwitch, NgSwitchCase, NgTemplateOutlet, AsyncPipe, FormsModule, TranslateModule, LucideAngularModule,
    SwipeToCloseDirective, BrandLoaderComponent, WalletPickerComponent, InlineCalendarComponent,
  ],
  templateUrl: './debts.html',
  styleUrls: ['./debts.css', '../wallets/wallets.css', '../expense/expense.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DebtsComponent implements OnDestroy {
  private debtService = inject(DebtService);
  private walletService = inject(WalletService);
  private debtReminders = inject(DebtReminderService);
  private authService = inject(AuthService);
  private translate = inject(TranslateService);
  private cdr = inject(ChangeDetectorRef);
  private route = inject(ActivatedRoute);
  formatService = inject(FormatService);

  readonly iconDebt = HandCoins;
  readonly iconPlus = Plus;
  readonly iconX = X;
  readonly iconSave = Save;
  readonly iconEdit = Pencil;
  readonly iconDelete = Trash2;
  readonly iconCheck = Check;
  readonly iconChevronRight = ChevronRight;
  readonly iconDue = CalendarClock;
  readonly iconCalendar = CalendarDays;
  readonly iconBack = ArrowLeft;
  readonly iconIn = ArrowDownLeft;
  readonly iconOut = ArrowUpRight;

  readonly isPersonal$ = this.authService.userProfile$.pipe(map(p => isPersonalContext(p)));

  vm: DebtsViewModel | null = null;
  isLoading = true;
  tab: DebtDirection = 'lent';
  showSettled = false;
  private uid: string | null = null;

  // Sheet
  sheetMode: SheetMode | null = null;
  private sheetHistoryActive = false;
  isSaving = false;

  // Debt form
  editingDebt: DebtView | null = null;
  formDirection: DebtDirection = 'lent';
  personName = '';
  personTouched = false;
  amountDisplay = '';
  amountValue = 0;
  debtDate = localDateKey();
  dueDate = '';
  note = '';
  walletId = DEFAULT_WALLET_ID;

  // Detail + payment
  detail: DebtView | null = null;
  paymentDisplay = '';
  paymentValue = 0;
  paymentDate = localDateKey();
  paymentWalletId = DEFAULT_WALLET_ID;

  /** Which date the in-sheet calendar is picking; null = the form is shown. */
  datePickerFor: 'debtDate' | 'dueDate' | 'paymentDate' | null = null;

  private pendingDetailId: string | null = null;
  private subs = new Subscription();

  constructor() {
    // The dashboard "due" card and the due-date reminder link here with
    // ?debt=<id>. A reminder tapped while this page is already open changes
    // only the query param, so open it now if the debts are already loaded.
    this.subs.add(this.route.queryParamMap.subscribe(params => {
      this.pendingDetailId = params.get('debt');
      if (this.vm) this.openPendingDetail(this.vm.all);
    }));
    this.subs.add(combineLatest([this.debtService.views$, this.authService.userProfile$]).subscribe(([views, profile]) => {
      this.uid = profile?.uid ?? null;
      const open = views.filter(v => !v.settled);
      this.vm = {
        all: views,
        lent: views.filter(v => v.direction === 'lent'),
        borrowed: views.filter(v => v.direction === 'borrowed'),
        owedToMe: open.filter(v => v.direction === 'lent').reduce((s, v) => s + v.remaining, 0),
        iOwe: open.filter(v => v.direction === 'borrowed').reduce((s, v) => s + v.remaining, 0),
        currency: profile?.currency || 'MMK',
      };
      this.isLoading = false;
      this.openPendingDetail(views);
      if (this.detail) this.detail = views.find(v => v.id === this.detail!.id) || null;
      this.cdr.markForCheck();
    }));
  }

  private openPendingDetail(views: DebtView[]): void {
    if (!this.pendingDetailId) return;
    const target = views.find(v => v.id === this.pendingDetailId);
    this.pendingDetailId = null;
    if (!target) return;
    this.tab = target.direction;
    this.openDetail(target);
    this.cdr.markForCheck();
  }

  ngOnDestroy(): void {
    this.subs.unsubscribe();
    document.body.classList.remove('wal-sheet-modal-open');
  }

  // ── List ──

  get tabDebts(): DebtView[] {
    return (this.tab === 'lent' ? this.vm?.lent : this.vm?.borrowed) || [];
  }

  get openDebts(): DebtView[] {
    return this.tabDebts.filter(d => !d.settled);
  }

  get settledDebts(): DebtView[] {
    return this.tabDebts.filter(d => d.settled);
  }

  /** Open debts per person, so "Ko Aung owes me 80,000 in total" reads at a glance. */
  get personTotals(): { name: string; remaining: number; count: number }[] {
    const byName = new Map<string, { name: string; remaining: number; count: number }>();
    for (const d of this.openDebts) {
      const key = d.personName.trim().toLowerCase();
      const entry = byName.get(key) || { name: d.personName.trim(), remaining: 0, count: 0 };
      entry.remaining += d.remaining;
      entry.count += 1;
      byName.set(key, entry);
    }
    return [...byName.values()].filter(e => e.count > 1).sort((a, b) => b.remaining - a.remaining);
  }

  setTab(tab: DebtDirection): void {
    this.tab = tab;
    this.showSettled = false;
  }

  progress(d: DebtView): number {
    return d.amount > 0 ? Math.min(100, Math.round((d.paid / d.amount) * 100)) : 0;
  }

  trackById(_: number, d: { id: string }): string {
    return d.id;
  }

  /** Names typed before, for one-tap entry. */
  get nameSuggestions(): string[] {
    const typed = this.personName.trim().toLowerCase();
    const seen = new Set<string>();
    const names: string[] = [];
    for (const d of this.vm?.all || []) {
      const name = d.personName.trim();
      const key = name.toLowerCase();
      if (!name || seen.has(key) || key === typed) continue;
      if (typed && !key.includes(typed)) continue;
      seen.add(key);
      names.push(name);
      if (names.length >= 6) break;
    }
    return names;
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
    this.datePickerFor = null;
    document.body.classList.remove('wal-sheet-modal-open');
    this.resetDebtForm();
    this.resetPaymentForm();
    this.detail = null;
    this.isSaving = false;
    this.cdr.markForCheck();
  }

  /** Edit and payment sheets opened from a debt step back to it. */
  backFromSubSheet(): void {
    if (this.datePickerFor) {
      this.closeDatePicker();
      return;
    }
    if (this.detail && this.sheetMode !== 'detail') {
      this.resetDebtForm();
      this.resetPaymentForm();
      this.sheetMode = 'detail';
      this.cdr.markForCheck();
      return;
    }
    this.closeSheet();
  }

  @HostListener('window:popstate')
  onPopState(): void {
    if (!this.sheetMode) return;
    if (this.datePickerFor) {
      // Back closes only the calendar; re-arm the sheet's history entry.
      history.pushState(null, '');
      this.closeDatePicker();
      return;
    }
    if (this.detail && this.sheetMode !== 'detail') {
      history.pushState(null, '');
      this.backFromSubSheet();
      return;
    }
    this.sheetHistoryActive = false;
    this.reallyCloseSheet();
  }

  // ── In-sheet calendar ──

  openDatePicker(target: 'debtDate' | 'dueDate' | 'paymentDate'): void {
    this.datePickerFor = target;
    this.cdr.markForCheck();
  }

  closeDatePicker(): void {
    this.datePickerFor = null;
    this.cdr.markForCheck();
  }

  get datePickerValue(): string {
    if (this.datePickerFor === 'dueDate') return this.dueDate || this.debtDate;
    if (this.datePickerFor === 'paymentDate') return this.paymentDate;
    return this.debtDate;
  }

  /** A due date can't be before the loan; a repayment can't be before the loan either. */
  get datePickerMin(): string | null {
    if (this.datePickerFor === 'dueDate') return this.debtDate;
    if (this.datePickerFor === 'paymentDate') return this.detail?.date || null;
    return null;
  }

  onDatePicked(date: string): void {
    if (this.datePickerFor === 'dueDate') this.dueDate = date;
    else if (this.datePickerFor === 'paymentDate') this.paymentDate = date;
    else {
      this.debtDate = date;
      // Keep the due date valid if the loan date moved past it.
      if (this.dueDate && this.dueDate < date) this.dueDate = '';
    }
    this.closeDatePicker();
  }

  // ── Add / edit ──

  openAdd(): void {
    this.resetDebtForm();
    this.formDirection = this.tab;
    this.walletId = this.walletService.getLastWalletId(this.uid);
    this.openSheet('debt');
  }

  openEdit(d: DebtView): void {
    this.editingDebt = d;
    this.formDirection = d.direction;
    this.personName = d.personName;
    this.amountValue = d.amount;
    this.amountDisplay = this.formatWithCommas(d.amount);
    this.debtDate = d.date;
    this.dueDate = d.dueDate || '';
    this.note = d.note || '';
    this.walletId = d.walletId || DEFAULT_WALLET_ID;
    this.openSheet('debt');
  }

  onAmountInput(event: Event): void {
    const { display, value } = this.parseAmountInput(event);
    this.amountDisplay = display;
    this.amountValue = value;
  }

  get debtFormValid(): boolean {
    return !!this.personName.trim() && this.amountValue > 0 && !!this.debtDate && (!this.dueDate || this.dueDate >= this.debtDate);
  }

  async saveDebt(): Promise<void> {
    this.personTouched = true;
    if (!this.debtFormValid || this.isSaving) return;
    this.isSaving = true;
    this.cdr.markForCheck();
    const editing = this.editingDebt;
    const hasDueDate = !!this.dueDate;
    try {
      await this.debtService.saveDebt({
        direction: this.formDirection,
        personName: this.personName,
        amount: this.amountValue,
        date: this.debtDate,
        dueDate: this.dueDate || null,
        note: this.note,
        walletId: this.walletId,
      }, editing?.id);
      if (!editing) this.walletService.rememberWallet(this.uid, this.walletId);
      Toast.fire({ icon: 'success', title: this.translate.instant(editing ? 'DEBT_UPDATED' : 'DEBT_ADDED') });
      // A due date is the moment a reminder makes sense: ask for notification
      // permission now (Android shows its prompt only once; later calls are silent).
      if (hasDueDate && this.debtReminders.enabled) void this.debtReminders.ensurePermission();
      this.tab = this.formDirection;
      if (editing && this.detail) {
        this.isSaving = false;
        this.backFromSubSheet();
      } else {
        this.closeSheet();
      }
    } catch {
      Toast.fire({ icon: 'error', title: this.translate.instant('WALLET_SAVE_ERROR') });
      this.isSaving = false;
      this.cdr.markForCheck();
    }
  }

  async deleteDebt(d: DebtView): Promise<void> {
    const result = await Swal.fire({
      title: this.translate.instant('CONFIRM_DELETE_TITLE'),
      text: this.translate.instant('DEBT_DELETE_CONFIRM', { name: d.personName }),
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: this.translate.instant('DELETE_BUTTON'),
      cancelButtonText: this.translate.instant('CANCEL_BUTTON'),
      reverseButtons: true,
    });
    if (!result.isConfirmed) return;
    try {
      await this.debtService.deleteDebt(d.id);
      Toast.fire({ icon: 'success', title: this.translate.instant('DEBT_DELETED') });
      this.closeSheet();
    } catch {
      Toast.fire({ icon: 'error', title: this.translate.instant('WALLET_SAVE_ERROR') });
    }
  }

  private resetDebtForm(): void {
    this.editingDebt = null;
    this.formDirection = this.tab;
    this.personName = '';
    this.personTouched = false;
    this.amountDisplay = '';
    this.amountValue = 0;
    this.debtDate = localDateKey();
    this.dueDate = '';
    this.note = '';
    this.walletId = DEFAULT_WALLET_ID;
  }

  // ── Detail + payments ──

  openDetail(d: DebtView): void {
    this.detail = d;
    this.openSheet('detail');
  }

  openPayment(): void {
    if (!this.detail) return;
    this.resetPaymentForm();
    // Most repayments clear the rest, so start there; it can be changed.
    this.paymentValue = this.detail.remaining;
    this.paymentDisplay = this.formatWithCommas(this.detail.remaining);
    this.paymentWalletId = this.detail.walletId || this.walletService.getLastWalletId(this.uid);
    // A loan dated in the future can't be repaid before it was made.
    if (this.paymentDate < this.detail.date) this.paymentDate = this.detail.date;
    this.sheetMode = 'payment';
    this.cdr.markForCheck();
  }

  onPaymentInput(event: Event): void {
    const { display, value } = this.parseAmountInput(event);
    this.paymentDisplay = display;
    this.paymentValue = value;
  }

  get paymentTooMuch(): boolean {
    return !!this.detail && this.paymentValue > this.detail.remaining;
  }

  get paymentValid(): boolean {
    return this.paymentValue > 0 && !this.paymentTooMuch && !!this.paymentDate;
  }

  async savePayment(): Promise<void> {
    if (!this.detail || !this.paymentValid || this.isSaving) return;
    this.isSaving = true;
    this.cdr.markForCheck();
    try {
      await this.debtService.addPayment(this.detail.id, {
        amount: this.paymentValue,
        date: this.paymentDate,
        walletId: this.paymentWalletId,
      });
      const settled = this.paymentValue >= this.detail.remaining;
      Toast.fire({ icon: 'success', title: this.translate.instant(settled ? 'DEBT_SETTLED' : 'DEBT_PAYMENT_SAVED') });
      this.isSaving = false;
      this.backFromSubSheet();
    } catch {
      Toast.fire({ icon: 'error', title: this.translate.instant('WALLET_SAVE_ERROR') });
      this.isSaving = false;
      this.cdr.markForCheck();
    }
  }

  async deletePayment(paymentId: string): Promise<void> {
    if (!this.detail) return;
    const result = await Swal.fire({
      title: this.translate.instant('CONFIRM_DELETE_TITLE'),
      text: this.translate.instant('DEBT_PAYMENT_DELETE_CONFIRM'),
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: this.translate.instant('DELETE_BUTTON'),
      cancelButtonText: this.translate.instant('CANCEL_BUTTON'),
      reverseButtons: true,
    });
    if (!result.isConfirmed || !this.detail) return;
    try {
      await this.debtService.deletePayment(this.detail.id, paymentId);
      Toast.fire({ icon: 'success', title: this.translate.instant('DEBT_PAYMENT_DELETED') });
    } catch {
      Toast.fire({ icon: 'error', title: this.translate.instant('WALLET_SAVE_ERROR') });
    }
  }

  private resetPaymentForm(): void {
    this.paymentDisplay = '';
    this.paymentValue = 0;
    this.paymentDate = localDateKey();
    this.paymentWalletId = DEFAULT_WALLET_ID;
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
