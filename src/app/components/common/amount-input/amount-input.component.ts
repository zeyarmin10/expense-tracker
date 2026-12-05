import {
  ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, Input, ViewChild, forwardRef, inject,
} from '@angular/core';
import { NgFor, NgIf } from '@angular/common';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { TranslateModule } from '@ngx-translate/core';
import { LucideAngularModule, X } from 'lucide-angular';
import { FormatService } from '../../../services/format.service';
import { AMOUNT_STEPS, AMOUNT_STEPS_DEFAULT } from '../../../core/constants/app.constants';
import { toAsciiDigits } from '../../../utils/local-digits';
import { MAX_AMOUNT, clampAmountDigits } from '../../../utils/amount-limit';

/** What the form control holds: a number, or '' while the field is empty. */
export type AmountValue = number | '';

/**
 * The app's one amount field: a big number with the currency name right
 * after it, the amount in words underneath ("သုံးသိန်း ကျပ်", so a missing
 * zero is easy to spot), and quick-add buttons sized to the currency's own
 * banknotes (AMOUNT_STEPS) that add to what is there. Uses the phone's own number keyboard.
 *
 * Works with formControlName and [(ngModel)]. The value is a number, or ''
 * when empty (what the forms' `required` / `min` validators expect).
 */
@Component({
  selector: 'app-amount-input',
  standalone: true,
  imports: [NgIf, NgFor, TranslateModule, LucideAngularModule],
  templateUrl: './amount-input.component.html',
  styleUrls: ['./amount-input.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => AmountInputComponent), multi: true }],
})
export class AmountInputComponent implements ControlValueAccessor {
  formatService = inject(FormatService);
  private cdr = inject(ChangeDetectorRef);

  /** Translation key of the label above the number. */
  @Input() labelKey = 'AMOUNT';
  @Input() currency = 'MMK';
  @Input() inputId = '';
  /** Shows the error state (the caller decides when: usually invalid and touched). */
  @Input() invalid = false;
  /** The quick-add buttons (+10,000 / +50,000 / +100,000 for kyat; see AMOUNT_STEPS). */
  @Input() showSteps = true;
  /** The amount in words under the number. */
  @Input() showWords = true;
  /** Keep a 0 that comes from the model (e.g. a wallet's actual balance can be 0); otherwise 0 shows as empty. */
  @Input() allowZero = false;

  @ViewChild('input', { static: true }) inputRef!: ElementRef<HTMLInputElement>;

  readonly iconClear = X;
  display = '';
  value: AmountValue = '';
  disabled = false;

  private onChange: (value: AmountValue) => void = () => {};
  private onTouched: () => void = () => {};

  get steps(): number[] {
    return AMOUNT_STEPS[(this.currency || '').toUpperCase()] ?? AMOUNT_STEPS_DEFAULT;
  }

  get words(): string | null {
    if (!this.showWords || !(typeof this.value === 'number' && this.value > 0)) return null;
    return this.formatService.formatAmountInWords(this.value, this.currency || 'MMK');
  }

  /** The typed text in the app language's digits (၁,၅၀၀ in Burmese), like every other number on screen. */
  get shown(): string {
    return this.formatService.toLocalDigits(this.display);
  }

  /** What sizes the field: the typed text, or the placeholder while empty. */
  get sizer(): string {
    return this.shown || this.formatService.amountPlaceholder();
  }

  // ── ControlValueAccessor ──

  writeValue(value: unknown): void {
    const n = typeof value === 'number' ? value : parseFloat(String(value ?? '').replace(/,/g, ''));
    this.value = Number.isFinite(n) && (n > 0 || (this.allowZero && n === 0 && value !== '' && value !== null)) ? n : '';
    this.display = this.value === '' ? '' : this.withCommas(this.value);
    this.cdr.markForCheck();
  }

  registerOnChange(fn: (value: AmountValue) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(disabled: boolean): void {
    this.disabled = disabled;
    this.cdr.markForCheck();
  }

  // ── Events ──

  onInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    let raw = toAsciiDigits(input.value).replace(/[^\d.]/g, '');
    const parts = raw.split('.');
    if (parts.length > 2) raw = parts[0] + '.' + parts.slice(1).join('');
    raw = clampAmountDigits(raw);
    const intPart = (raw.split('.')[0] || '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const decPart = raw.includes('.') ? '.' + (raw.split('.')[1] || '').slice(0, 2) : '';
    this.display = intPart + decPart;
    // Local digits go back in as they were typed; the app-wide local-digit
    // listener turns them into ASCII before the next keystroke reaches here.
    input.value = this.shown;
    const parsed = parseFloat(raw);
    this.value = raw && Number.isFinite(parsed) ? parsed : '';
    this.onChange(this.value);
  }

  onBlur(): void {
    this.onTouched();
  }

  addStep(step: number): void {
    if (this.disabled) return;
    const next = Math.round(((typeof this.value === 'number' ? this.value : 0) + step) * 100) / 100;
    // A step that would pass the nine-digit limit does nothing.
    if (next > MAX_AMOUNT) return;
    this.set(next);
  }

  clear(): void {
    if (this.disabled) return;
    this.set('');
    this.inputRef.nativeElement.focus();
  }

  /** Focus the number (e.g. when a form opens). */
  focus(): void {
    this.inputRef.nativeElement.focus();
  }

  stepLabel(step: number): string {
    return '+' + this.formatService.formatAmountShort(step, this.currency || 'MMK', false);
  }

  private set(value: AmountValue): void {
    this.value = value;
    this.display = value === '' ? '' : this.withCommas(value);
    this.onChange(value);
    this.onTouched();
    this.cdr.markForCheck();
  }

  private withCommas(value: number): string {
    const [i, d] = String(value).split('.');
    return i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (d ? '.' + d : '');
  }
}
