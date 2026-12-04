import {
  ChangeDetectionStrategy, ChangeDetectorRef, Component, HostListener, OnDestroy, inject,
} from '@angular/core';
import { AsyncPipe, DatePipe, NgFor, NgIf, NgSwitch, NgSwitchCase } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import {
  ArrowDownLeft, ArrowLeft, ArrowLeftRight, ArrowUpRight, Archive, ArchiveRestore, CalendarDays, ChevronDown, ChevronRight,
  LucideAngularModule, Pencil, Plus, Save, SlidersHorizontal, Trash2, Wallet as WalletIcon, X,
} from 'lucide-angular';
import Swal from 'sweetalert2';
import { Subscription, combineLatest } from 'rxjs';
import { map } from 'rxjs/operators';
import { AuthService } from '../../services/auth';
import { FormatService } from '../../services/format.service';
import { createAppToast } from '../../services/toast';
import { isPersonalContext } from '../../services/user-data';
import {
  DEFAULT_WALLET_ID, Wallet, WalletBalance, WalletLedgerData, WalletMovement, WalletService, WalletType,
} from '../../services/wallet.service';
import { SwipeToCloseDirective } from '../../directives/swipe-to-close.directive';
import { BrandLoaderComponent } from '../common/brand-loader/brand-loader.component';
import { WALLET_TYPE_ICONS } from '../common/wallet-picker/wallet-picker.component';
import { InlineCalendarComponent } from '../common/inline-calendar/inline-calendar.component';
import { toAsciiDigits } from '../../utils/local-digits';

const Toast = createAppToast();

interface WalletsViewModel {
  balances: WalletBalance[];
  data: WalletLedgerData;
  active: WalletBalance[];
  archived: WalletBalance[];
  total: number;
  currency: string;
}

type SheetMode = 'wallet' | 'transfer' | 'detail' | 'adjust';

/** Common Myanmar wallets and banks, offered as one-tap names. */
const NAME_SUGGESTIONS: Record<WalletType, string[]> = {
  cash: [],
  mobile: ['KBZPay', 'WavePay', 'AYA Pay', 'CB Pay', 'UAB Pay', 'MytelPay'],
  bank: ['KBZ Bank', 'AYA Bank', 'CB Bank', 'Yoma Bank', 'UAB Bank'],
  other: [],
};

@Component({
  selector: 'app-wallets',
  standalone: true,
  imports: [NgIf, NgFor, NgSwitch, NgSwitchCase, AsyncPipe, FormsModule, TranslateModule, LucideAngularModule, SwipeToCloseDirective, BrandLoaderComponent, InlineCalendarComponent],
  templateUrl: './wallets.html',
  styleUrls: ['./wallets.css', '../expense/expense.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [DatePipe],
})
export class WalletsComponent implements OnDestroy {
  private walletService = inject(WalletService);
  private authService = inject(AuthService);
  private translate = inject(TranslateService);
  private cdr = inject(ChangeDetectorRef);
  private route = inject(ActivatedRoute);
  private datePipe = inject(DatePipe);
  formatService = inject(FormatService);

  readonly iconWallet = WalletIcon;
  readonly iconPlus = Plus;
  readonly iconX = X;
  readonly iconSave = Save;
  readonly iconTransfer = ArrowLeftRight;
  readonly iconIn = ArrowDownLeft;
  readonly iconOut = ArrowUpRight;
  readonly iconAdjust = SlidersHorizontal;
  readonly iconEdit = Pencil;
  readonly iconArchive = Archive;
  readonly iconRestore = ArchiveRestore;
  readonly iconDelete = Trash2;
  readonly iconChevronRight = ChevronRight;
  readonly iconChevronDown = ChevronDown;
  readonly iconCalendar = CalendarDays;
  readonly iconBack = ArrowLeft;
  readonly typeIcons = WALLET_TYPE_ICONS;
  readonly walletTypes: WalletType[] = ['cash', 'mobile', 'bank', 'other'];

  readonly isPersonal$ = this.authService.userProfile$.pipe(map(p => isPersonalContext(p)));

  private readonly vm$ = combineLatest([this.walletService.ledger$, this.authService.userProfile$]).pipe(
    map(([ledger, profile]) => {
      const active = ledger.balances.filter(b => !b.wallet.archived);
      const archived = ledger.balances.filter(b => b.wallet.archived);
      return {
        ...ledger,
        active,
        archived,
        // Archived wallets are hidden, so leave them out of the total too;
        // otherwise the hero wouldn't match the rows (or the dashboard strip).
        total: active.reduce((sum, b) => sum + b.balance, 0),
        currency: profile?.currency || 'MMK',
      };
    }),
  );

  vm: WalletsViewModel | null = null;
  isLoading = true;
  showArchived = false;

  // ── Sheet state ──
  sheetMode: SheetMode | null = null;
  private sheetHistoryActive = false;
  isSaving = false;
  /** The transfer form's calendar, drawn in place of the form. */
  isDatePickerOpen = false;

  // Wallet form
  editingWallet: Wallet | null = null;
  walletName = '';
  walletType: WalletType = 'mobile';
  openingDisplay = '';
  openingValue = 0;
  walletNameTouched = false;

  // Transfer form
  transferFrom = DEFAULT_WALLET_ID;
  transferTo = '';
  transferAmountDisplay = '';
  transferAmount = 0;
  transferDate = this.today();
  transferNote = '';

  // Detail + adjust
  detailWallet: WalletBalance | null = null;
  detailMovements: WalletMovement[] = [];
  adjustDisplay = '';
  adjustValue: number | null = null;

  private pendingDetailId: string | null = null;
  private subs = new Subscription();
  private latestBalances: WalletBalance[] = [];

  constructor() {
    // Dashboard chips link here with ?wallet=<id> to open that wallet.
    this.subs.add(this.route.queryParamMap.subscribe(params => {
      const id = params.get('wallet');
      if (!id) return;
      this.pendingDetailId = id;
    }));
    this.subs.add(this.vm$.subscribe(vm => {
      this.vm = vm;
      this.isLoading = false;
      this.latestBalances = vm.balances;
      if (this.pendingDetailId) {
        const target = vm.balances.find(b => b.wallet.id === this.pendingDetailId);
        this.pendingDetailId = null;
        if (target) this.openDetail(target);
      }
      // Keep an open detail sheet in step with new records.
      if (this.detailWallet) {
        const fresh = vm.balances.find(b => b.wallet.id === this.detailWallet!.wallet.id) || null;
        if (!fresh) {
          // Deleted (here or on another device): an empty sheet would stay open.
          this.closeSheet();
        } else {
          this.detailWallet = fresh;
          this.detailMovements = this.movementsFor(fresh.wallet.id);
        }
      }
      this.cdr.markForCheck();
    }));
  }

  ngOnDestroy(): void {
    this.subs.unsubscribe();
    document.body.classList.remove('wal-sheet-modal-open');
  }

  // ── Display helpers ──

  displayName(wallet: Wallet | null | undefined): string {
    if (!wallet) return '';
    return wallet.name || this.translate.instant('WALLET_DEFAULT_CASH');
  }

  walletNameById(id: string | null | undefined): string {
    const wallet = this.latestBalances.find(b => b.wallet.id === id)?.wallet;
    return wallet ? this.displayName(wallet) : this.translate.instant('WALLET_DEFAULT_CASH');
  }

  typeLabelKey(type: WalletType): string {
    return `WALLET_TYPE_${type.toUpperCase()}`;
  }

  get nameSuggestions(): string[] {
    return NAME_SUGGESTIONS[this.walletType] || [];
  }

  movementLabel(m: WalletMovement): string {
    switch (m.kind) {
      case 'expense': return m.title || this.translate.instant('NAV_EXPENSE');
      case 'income': return m.title || this.translate.instant('NAV_INCOME');
      case 'adjustment': return m.title || this.translate.instant('WALLET_ADJUSTMENT');
      case 'transferIn':
        return this.translate.instant('WALLET_TRANSFER_FROM', { name: this.walletNameById(m.otherWalletId) });
      case 'transferOut':
        return this.translate.instant('WALLET_TRANSFER_TO', { name: this.walletNameById(m.otherWalletId) });
      case 'debtLent': return this.translate.instant('DEBT_MOVE_LENT', { name: m.title });
      case 'debtBorrowed': return this.translate.instant('DEBT_MOVE_BORROWED', { name: m.title });
      case 'debtRepaidToMe': return this.translate.instant('DEBT_MOVE_REPAID_TO_ME', { name: m.title });
      case 'debtRepaidByMe': return this.translate.instant('DEBT_MOVE_REPAID_BY_ME', { name: m.title });
    }
  }

  trackByWallet(_: number, b: WalletBalance): string {
    return b.wallet.id;
  }

  trackByMovement(_: number, m: WalletMovement): string {
    return `${m.kind}:${m.id}`;
  }

  get activeWalletChoices(): Wallet[] {
    return this.latestBalances.filter(b => !b.wallet.archived).map(b => b.wallet);
  }

  // ── Sheet open/close (history-backed, so Android Back closes it) ──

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
    this.isDatePickerOpen = false;
    document.body.classList.remove('wal-sheet-modal-open');
    // Closing abandons whatever was typed (same rule as every other form).
    this.resetWalletForm();
    this.resetTransferForm();
    this.detailWallet = null;
    this.detailMovements = [];
    this.adjustDisplay = '';
    this.adjustValue = null;
    this.isSaving = false;
    this.cdr.markForCheck();
  }

  /** Sub-sheets opened from the detail sheet step back to it. */
  backFromSubSheet(): void {
    if (this.isDatePickerOpen) {
      this.closeDatePicker();
      return;
    }
    if (this.detailWallet && this.sheetMode !== 'detail') {
      this.resetWalletForm();
      this.resetTransferForm();
      this.adjustDisplay = '';
      this.adjustValue = null;
      this.sheetMode = 'detail';
      this.cdr.markForCheck();
      return;
    }
    this.closeSheet();
  }

  @HostListener('window:popstate')
  onPopState(): void {
    if (!this.sheetMode) return;
    if (this.isDatePickerOpen) {
      // Back closes only the calendar; re-arm the sheet's history entry.
      history.pushState(null, '');
      this.closeDatePicker();
      return;
    }
    if (this.detailWallet && this.sheetMode !== 'detail') {
      // Back from Edit/Adjust returns to the wallet, keeping the history entry.
      history.pushState(null, '');
      this.backFromSubSheet();
      return;
    }
    this.sheetHistoryActive = false;
    this.reallyCloseSheet();
  }

  // ── Wallet add / edit ──

  openAddWallet(): void {
    this.resetWalletForm();
    this.openSheet('wallet');
  }

  openEditWallet(wallet: Wallet): void {
    this.editingWallet = wallet;
    this.walletName = wallet.name;
    this.walletType = wallet.type;
    this.openingValue = wallet.openingBalance;
    this.openingDisplay = wallet.openingBalance ? this.formatWithCommas(wallet.openingBalance) : '';
    this.openSheet('wallet');
  }

  selectWalletType(type: WalletType): void {
    this.walletType = type;
  }

  useSuggestion(name: string): void {
    this.walletName = name;
    this.walletNameTouched = true;
  }

  get walletNameInvalid(): boolean {
    // The built-in Cash wallet may keep an empty name (shown translated).
    return !this.walletName.trim() && !this.editingWallet?.isDefault;
  }

  onOpeningInput(event: Event): void {
    const { display, value } = this.parseAmountInput(event, true);
    this.openingDisplay = display;
    this.openingValue = value ?? 0;
  }

  async saveWallet(): Promise<void> {
    this.walletNameTouched = true;
    if (this.walletNameInvalid || this.isSaving) return;
    this.isSaving = true;
    this.cdr.markForCheck();
    try {
      await this.walletService.saveWallet(
        { name: this.walletName, type: this.editingWallet?.isDefault ? 'cash' : this.walletType, openingBalance: this.openingValue },
        this.editingWallet?.id,
      );
      Toast.fire({ icon: 'success', title: this.translate.instant(this.editingWallet ? 'WALLET_UPDATED' : 'WALLET_ADDED') });
      if (this.detailWallet && this.editingWallet) {
        this.isSaving = false;
        this.backFromSubSheet();
      } else {
        this.closeSheet();
      }
    } catch (error: any) {
      Toast.fire({ icon: 'error', title: this.translate.instant('WALLET_SAVE_ERROR') });
      this.isSaving = false;
      this.cdr.markForCheck();
    }
  }

  async toggleArchive(balance: WalletBalance): Promise<void> {
    const wallet = balance.wallet;
    if (wallet.isDefault) return;
    if (!wallet.archived && Math.abs(balance.balance) >= 0.005) {
      // Money left in an archived wallet drops out of the total without a
      // trace, so say so and point at Transfer / Adjust first.
      const result = await Swal.fire({
        title: this.translate.instant('WALLET_ARCHIVE_CONFIRM_TITLE'),
        html: this.translate.instant('WALLET_ARCHIVE_HAS_BALANCE', {
          name: this.escapeHtml(this.displayName(wallet)),
          amount: this.formatService.formatAmountWithSymbolHtml(balance.balance, this.vm?.currency || 'MMK'),
        }),
        icon: 'warning',
        showCancelButton: true,
        confirmButtonText: this.translate.instant('WALLET_ARCHIVE'),
        cancelButtonText: this.translate.instant('CANCEL_BUTTON'),
        reverseButtons: true,
      });
      if (!result.isConfirmed) return;
    }
    try {
      await this.walletService.setArchived(wallet.id, !wallet.archived);
      Toast.fire({ icon: 'success', title: this.translate.instant(wallet.archived ? 'WALLET_RESTORED' : 'WALLET_ARCHIVED') });
      this.closeSheet();
    } catch {
      Toast.fire({ icon: 'error', title: this.translate.instant('WALLET_SAVE_ERROR') });
    }
  }

  async deleteWallet(balance: WalletBalance): Promise<void> {
    const wallet = balance.wallet;
    if (wallet.isDefault || balance.movementCount > 0) return;
    const result = await Swal.fire({
      title: this.translate.instant('CONFIRM_DELETE_TITLE'),
      text: this.translate.instant('WALLET_DELETE_CONFIRM', { name: this.displayName(wallet) }),
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: this.translate.instant('DELETE_BUTTON'),
      cancelButtonText: this.translate.instant('CANCEL_BUTTON'),
      reverseButtons: true,
    });
    if (!result.isConfirmed) return;
    try {
      await this.walletService.deleteWallet(wallet.id);
      Toast.fire({ icon: 'success', title: this.translate.instant('WALLET_DELETED') });
      this.closeSheet();
    } catch {
      Toast.fire({ icon: 'error', title: this.translate.instant('WALLET_SAVE_ERROR') });
    }
  }

  private resetWalletForm(): void {
    this.editingWallet = null;
    this.walletName = '';
    this.walletType = 'mobile';
    this.openingDisplay = '';
    this.openingValue = 0;
    this.walletNameTouched = false;
  }

  // ── Transfer ──

  openDatePicker(): void {
    this.isDatePickerOpen = true;
    this.cdr.markForCheck();
  }

  closeDatePicker(): void {
    this.isDatePickerOpen = false;
    this.cdr.markForCheck();
  }

  openTransfer(fromId?: string): void {
    this.resetTransferForm();
    const choices = this.activeWalletChoices;
    this.transferFrom = fromId || choices[0]?.id || DEFAULT_WALLET_ID;
    this.transferTo = choices.find(w => w.id !== this.transferFrom)?.id || '';
    this.openSheet('transfer');
  }

  setTransferFrom(id: string): void {
    this.transferFrom = id;
    if (this.transferTo === id) {
      this.transferTo = this.activeWalletChoices.find(w => w.id !== id)?.id || '';
    }
  }

  setTransferTo(id: string): void {
    if (id === this.transferFrom) return;
    this.transferTo = id;
  }

  onTransferAmountInput(event: Event): void {
    const { display, value } = this.parseAmountInput(event, false);
    this.transferAmountDisplay = display;
    this.transferAmount = value ?? 0;
  }

  get transferValid(): boolean {
    return this.transferAmount > 0 && !!this.transferTo && this.transferTo !== this.transferFrom && !!this.transferDate;
  }

  async saveTransfer(): Promise<void> {
    if (!this.transferValid || this.isSaving) return;
    this.isSaving = true;
    this.cdr.markForCheck();
    try {
      await this.walletService.addTransfer({
        kind: 'transfer',
        fromWalletId: this.transferFrom,
        toWalletId: this.transferTo,
        amount: this.transferAmount,
        date: this.transferDate,
        note: this.transferNote,
      });
      Toast.fire({ icon: 'success', title: this.translate.instant('WALLET_TRANSFER_SAVED') });
      this.isSaving = false;
      // Started from a wallet's detail: return there to see the new entry.
      if (this.detailWallet) this.backFromSubSheet();
      else this.closeSheet();
    } catch {
      Toast.fire({ icon: 'error', title: this.translate.instant('WALLET_SAVE_ERROR') });
      this.isSaving = false;
      this.cdr.markForCheck();
    }
  }

  private resetTransferForm(): void {
    this.transferFrom = DEFAULT_WALLET_ID;
    this.transferTo = '';
    this.transferAmountDisplay = '';
    this.transferAmount = 0;
    this.transferDate = this.today();
    this.transferNote = '';
  }

  // ── Detail + adjust ──

  openDetail(balance: WalletBalance): void {
    this.detailWallet = balance;
    this.detailMovements = this.movementsFor(balance.wallet.id);
    this.openSheet('detail');
  }

  openAdjust(): void {
    if (!this.detailWallet) return;
    this.adjustValue = null;
    this.adjustDisplay = '';
    this.sheetMode = 'adjust';
    this.cdr.markForCheck();
  }

  onAdjustInput(event: Event): void {
    const { display, value } = this.parseAmountInput(event, true);
    this.adjustDisplay = display;
    this.adjustValue = value;
  }

  get adjustDifference(): number {
    if (!this.detailWallet || this.adjustValue === null) return 0;
    return this.adjustValue - this.detailWallet.balance;
  }

  async saveAdjust(): Promise<void> {
    if (!this.detailWallet || this.adjustValue === null || this.isSaving) return;
    const diff = Math.round(this.adjustDifference * 100) / 100;
    if (diff === 0) {
      this.backFromSubSheet();
      return;
    }
    const walletId = this.detailWallet.wallet.id;
    this.isSaving = true;
    this.cdr.markForCheck();
    try {
      await this.walletService.addTransfer({
        kind: 'adjustment',
        fromWalletId: diff < 0 ? walletId : null,
        toWalletId: diff > 0 ? walletId : null,
        amount: Math.abs(diff),
        date: this.today(),
        note: '',
      });
      Toast.fire({ icon: 'success', title: this.translate.instant('WALLET_BALANCE_ADJUSTED') });
      this.isSaving = false;
      this.backFromSubSheet();
    } catch {
      Toast.fire({ icon: 'error', title: this.translate.instant('WALLET_SAVE_ERROR') });
      this.isSaving = false;
      this.cdr.markForCheck();
    }
  }

  async deleteMovement(m: WalletMovement): Promise<void> {
    // Only transfers/adjustments live here; other records are edited on their own pages.
    if (m.kind !== 'transferIn' && m.kind !== 'transferOut' && m.kind !== 'adjustment') return;
    const result = await Swal.fire({
      title: this.translate.instant('CONFIRM_DELETE_TITLE'),
      text: this.translate.instant('WALLET_TRANSFER_DELETE_CONFIRM'),
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: this.translate.instant('DELETE_BUTTON'),
      cancelButtonText: this.translate.instant('CANCEL_BUTTON'),
      reverseButtons: true,
    });
    if (!result.isConfirmed) return;
    try {
      await this.walletService.deleteTransfer(m.id);
      Toast.fire({ icon: 'success', title: this.translate.instant('WALLET_TRANSFER_DELETED') });
    } catch {
      Toast.fire({ icon: 'error', title: this.translate.instant('WALLET_SAVE_ERROR') });
    }
  }

  private movementsFor(walletId: string): WalletMovement[] {
    const vm = this.vm;
    if (!vm) return [];
    return this.walletService.movementsFor(walletId, vm.data).slice(0, 100);
  }

  // ── Amount input (same behaviour as the other amount fields) ──

  private parseAmountInput(event: Event, allowZero: boolean): { display: string; value: number | null } {
    const input = event.target as HTMLInputElement;
    let raw = toAsciiDigits(input.value).replace(/[^\d.]/g, '');
    const parts = raw.split('.');
    if (parts.length > 2) raw = parts[0] + '.' + parts.slice(1).join('');
    const intPart = (raw.split('.')[0] || '').replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const decPart = raw.includes('.') ? '.' + (raw.split('.')[1] || '').slice(0, 2) : '';
    const display = intPart + decPart;
    input.value = display;
    const parsed = raw === '' ? null : parseFloat(raw);
    const value = parsed === null || Number.isNaN(parsed) ? null : (allowZero || parsed > 0 ? parsed : null);
    return { display, value };
  }

  private escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
  }

  private formatWithCommas(value: number): string {
    const [i, d] = String(value).split('.');
    return i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (d ? '.' + d : '');
  }

  private today(): string {
    return this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '';
  }
}
