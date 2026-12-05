import {
  ChangeDetectionStrategy, ChangeDetectorRef, Component, HostListener, OnDestroy, inject,
} from '@angular/core';
import { AsyncPipe, NgFor, NgIf, NgSwitch, NgSwitchCase, NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import {
  ArrowLeft, CalendarClock, CalendarDays, Check, ChevronRight, LucideAngularModule, Minus, Pencil, Plus, Save,
  Target, Trash2, X,
} from 'lucide-angular';
import Swal from 'sweetalert2';
import { Subscription, combineLatest } from 'rxjs';
import { map } from 'rxjs/operators';
import { AuthService } from '../../services/auth';
import { FormatService } from '../../services/format.service';
import { createAppToast } from '../../services/toast';
import { isPersonalContext } from '../../services/user-data';
import { localDateKey } from '../../services/debt.service';
import { GoalService, GoalView } from '../../services/goal.service';
import { SwipeToCloseDirective } from '../../directives/swipe-to-close.directive';
import { BrandLoaderComponent } from '../common/brand-loader/brand-loader.component';
import { InlineCalendarComponent } from '../common/inline-calendar/inline-calendar.component';
import { AmountInputComponent } from '../common/amount-input/amount-input.component';

const Toast = createAppToast();

type SheetMode = 'goal' | 'detail' | 'entry';

interface GoalsViewModel {
  all: GoalView[];
  open: GoalView[];
  reached: GoalView[];
  totalSaved: number;
  currency: string;
}

@Component({
  selector: 'app-goals',
  standalone: true,
  imports: [
    NgIf, NgFor, NgSwitch, NgSwitchCase, NgTemplateOutlet, AsyncPipe, FormsModule, TranslateModule, LucideAngularModule,
    SwipeToCloseDirective, BrandLoaderComponent, InlineCalendarComponent, AmountInputComponent,
  ],
  templateUrl: './goals.html',
  // Same sheet, row and bar styles as Debts (wallets.css after debts.css).
  styleUrls: ['../debts/debts.css', './goals.css', '../wallets/wallets.css', '../expense/expense.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GoalsComponent implements OnDestroy {
  private goalService = inject(GoalService);
  private authService = inject(AuthService);
  private translate = inject(TranslateService);
  private cdr = inject(ChangeDetectorRef);
  private route = inject(ActivatedRoute);
  formatService = inject(FormatService);

  readonly iconGoal = Target;
  readonly iconPlus = Plus;
  readonly iconMinus = Minus;
  readonly iconX = X;
  readonly iconSave = Save;
  readonly iconEdit = Pencil;
  readonly iconDelete = Trash2;
  readonly iconCheck = Check;
  readonly iconChevronRight = ChevronRight;
  readonly iconDeadline = CalendarClock;
  readonly iconCalendar = CalendarDays;
  readonly iconBack = ArrowLeft;

  readonly isPersonal$ = this.authService.userProfile$.pipe(map(p => isPersonalContext(p)));

  vm: GoalsViewModel | null = null;
  isLoading = true;
  showReached = false;

  sheetMode: SheetMode | null = null;
  private sheetHistoryActive = false;
  isSaving = false;

  // Goal form
  editingGoal: GoalView | null = null;
  goalName = '';
  nameTouched = false;
  targetValue = 0;
  deadline = '';

  // Detail + add / take out
  detail: GoalView | null = null;
  entryKind: 'add' | 'withdraw' = 'add';
  entryValue = 0;
  entryDate = localDateKey();

  /** Which date the in-sheet calendar is picking; null = the form is shown. */
  datePickerFor: 'deadline' | 'entryDate' | null = null;

  private pendingDetailId: string | null = null;
  private subs = new Subscription();

  constructor() {
    // The dashboard goals card links here with ?goal=<id>.
    this.subs.add(this.route.queryParamMap.subscribe(params => {
      this.pendingDetailId = params.get('goal');
      if (this.vm) this.openPendingDetail(this.vm.all);
    }));
    this.subs.add(combineLatest([this.goalService.views$, this.authService.userProfile$]).subscribe(([views, profile]) => {
      const open = views.filter(v => !v.reached);
      this.vm = {
        all: views,
        open,
        reached: views.filter(v => v.reached),
        totalSaved: views.reduce((s, v) => s + v.saved, 0),
        currency: profile?.currency || 'MMK',
      };
      this.isLoading = false;
      this.openPendingDetail(views);
      if (this.detail) this.detail = views.find(v => v.id === this.detail!.id) || null;
      this.cdr.markForCheck();
    }));
  }

  private openPendingDetail(views: GoalView[]): void {
    if (!this.pendingDetailId) return;
    const target = views.find(v => v.id === this.pendingDetailId);
    this.pendingDetailId = null;
    if (target) this.openDetail(target);
  }

  ngOnDestroy(): void {
    this.subs.unsubscribe();
    document.body.classList.remove('wal-sheet-modal-open');
  }

  trackById(_: number, g: { id: string }): string {
    return g.id;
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
    this.resetGoalForm();
    this.resetEntryForm();
    this.detail = null;
    this.isSaving = false;
    this.cdr.markForCheck();
  }

  /** Edit and add / take out sheets opened from a goal step back to it. */
  backFromSubSheet(): void {
    if (this.datePickerFor) {
      this.closeDatePicker();
      return;
    }
    if (this.detail && this.sheetMode !== 'detail') {
      this.resetGoalForm();
      this.resetEntryForm();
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

  openDatePicker(target: 'deadline' | 'entryDate'): void {
    this.datePickerFor = target;
    this.cdr.markForCheck();
  }

  closeDatePicker(): void {
    this.datePickerFor = null;
    this.cdr.markForCheck();
  }

  get datePickerValue(): string {
    return this.datePickerFor === 'deadline' ? (this.deadline || localDateKey()) : this.entryDate;
  }

  /** A deadline in the past makes no sense for a new goal. */
  get datePickerMin(): string | null {
    return this.datePickerFor === 'deadline' ? localDateKey() : null;
  }

  onDatePicked(date: string): void {
    if (this.datePickerFor === 'deadline') this.deadline = date;
    else this.entryDate = date;
    this.closeDatePicker();
  }

  // ── Add / edit goal ──

  openAdd(): void {
    this.resetGoalForm();
    this.openSheet('goal');
  }

  openEdit(g: GoalView): void {
    this.editingGoal = g;
    this.goalName = g.name;
    this.targetValue = g.targetAmount;
    this.deadline = g.deadline || '';
    this.openSheet('goal');
  }

  get goalFormValid(): boolean {
    return !!this.goalName.trim() && this.targetValue > 0;
  }

  async saveGoal(): Promise<void> {
    this.nameTouched = true;
    if (!this.goalFormValid || this.isSaving) return;
    this.isSaving = true;
    this.cdr.markForCheck();
    const editing = this.editingGoal;
    try {
      await this.goalService.saveGoal({ name: this.goalName, targetAmount: this.targetValue, deadline: this.deadline || null }, editing?.id);
      Toast.fire({ icon: 'success', title: this.translate.instant('GOAL_SAVED') });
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

  async deleteGoal(g: GoalView): Promise<void> {
    const result = await Swal.fire({
      title: this.translate.instant('CONFIRM_DELETE_TITLE'),
      text: this.translate.instant('GOAL_DELETE_CONFIRM', { name: g.name }),
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: this.translate.instant('DELETE_BUTTON'),
      cancelButtonText: this.translate.instant('CANCEL_BUTTON'),
      reverseButtons: true,
    });
    if (!result.isConfirmed) return;
    try {
      await this.goalService.deleteGoal(g.id);
      Toast.fire({ icon: 'success', title: this.translate.instant('GOAL_DELETED') });
      this.closeSheet();
    } catch {
      Toast.fire({ icon: 'error', title: this.translate.instant('WALLET_SAVE_ERROR') });
    }
  }

  private resetGoalForm(): void {
    this.editingGoal = null;
    this.goalName = '';
    this.nameTouched = false;
    this.targetValue = 0;
    this.deadline = '';
  }

  // ── Detail + add / take out ──

  openDetail(g: GoalView): void {
    this.detail = g;
    this.openSheet('detail');
  }

  openEntry(kind: 'add' | 'withdraw'): void {
    if (!this.detail) return;
    this.resetEntryForm();
    this.entryKind = kind;
    // Adding: start from the monthly step when there is one; it can be changed.
    if (kind === 'add' && this.detail.perMonth) this.entryValue = Math.min(this.detail.perMonth, this.detail.remaining);
    this.sheetMode = 'entry';
    this.cdr.markForCheck();
  }

  get withdrawTooMuch(): boolean {
    return this.entryKind === 'withdraw' && !!this.detail && this.entryValue > this.detail.saved;
  }

  get entryValid(): boolean {
    return this.entryValue > 0 && !this.withdrawTooMuch && !!this.entryDate;
  }

  async saveEntry(): Promise<void> {
    const goal = this.detail;
    if (!goal || !this.entryValid || this.isSaving) return;
    this.isSaving = true;
    this.cdr.markForCheck();
    const adding = this.entryKind === 'add';
    try {
      await this.goalService.addEntry(goal.id, adding ? this.entryValue : -this.entryValue, this.entryDate);
      const justReached = adding && !goal.reached && this.entryValue >= goal.remaining;
      Toast.fire({
        icon: 'success',
        title: justReached
          ? this.translate.instant('GOAL_REACHED_TOAST', { name: goal.name })
          : this.translate.instant(adding ? 'GOAL_MONEY_ADDED' : 'GOAL_MONEY_TAKEN'),
      });
      this.isSaving = false;
      this.backFromSubSheet();
    } catch {
      Toast.fire({ icon: 'error', title: this.translate.instant('WALLET_SAVE_ERROR') });
      this.isSaving = false;
      this.cdr.markForCheck();
    }
  }

  async deleteEntry(entryId: string): Promise<void> {
    if (!this.detail) return;
    const result = await Swal.fire({
      title: this.translate.instant('CONFIRM_DELETE_TITLE'),
      text: this.translate.instant('GOAL_ENTRY_DELETE_CONFIRM'),
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: this.translate.instant('DELETE_BUTTON'),
      cancelButtonText: this.translate.instant('CANCEL_BUTTON'),
      reverseButtons: true,
    });
    if (!result.isConfirmed || !this.detail) return;
    try {
      await this.goalService.deleteEntry(this.detail.id, entryId);
    } catch {
      Toast.fire({ icon: 'error', title: this.translate.instant('WALLET_SAVE_ERROR') });
    }
  }

  private resetEntryForm(): void {
    this.entryKind = 'add';
    this.entryValue = 0;
    this.entryDate = localDateKey();
  }
}
