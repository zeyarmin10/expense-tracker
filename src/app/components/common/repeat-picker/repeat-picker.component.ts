import { AfterViewChecked, ChangeDetectionStrategy, Component, ElementRef, EventEmitter, Input, Output, inject } from '@angular/core';
import { NgFor, NgIf } from '@angular/common';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { BellRing, LucideAngularModule, Repeat, Zap } from 'lucide-angular';
import { FormatService } from '../../../services/format.service';
import { RecurringFrequency, RecurringMode } from '../../../services/recurring.service';
import { BURMESE_DAY_NAMES, BURMESE_MONTH_FULL_NAMES } from '../../../core/constants/app.constants';

export interface RepeatSettings {
  frequency: RecurringFrequency;
  mode: RecurringMode;
}

/**
 * "Every month on day 5" in the app language. Shared by the form switch,
 * the Recurring page and the dashboard card.
 */
export function describeRepeat(
  frequency: RecurringFrequency,
  dateKey: string,
  translate: TranslateService,
  formatService: FormatService,
): string {
  const [y, m, d] = (dateKey || '').split('-').map(Number);
  if (!y) return '';
  const date = new Date(y, (m || 1) - 1, d || 1, 12);
  const lang = translate.currentLang || 'en';
  if (frequency === 'weekly') {
    const day = lang === 'my'
      ? BURMESE_DAY_NAMES[date.getDay()]
      : safeIntl(lang, { weekday: 'long' }, date);
    return translate.instant('RECURRING_EVERY_WEEK', { day });
  }
  if (frequency === 'monthly') {
    return translate.instant('RECURRING_EVERY_MONTH', { day: formatService.formatCount(date.getDate()) });
  }
  const month = lang === 'my'
    ? BURMESE_MONTH_FULL_NAMES[safeIntl('en', { month: 'long' }, date) as keyof typeof BURMESE_MONTH_FULL_NAMES]
    : safeIntl(lang, { month: 'long' }, date);
  return translate.instant('RECURRING_EVERY_YEAR', { month, day: formatService.formatCount(date.getDate()) });
}

function safeIntl(lang: string, options: Intl.DateTimeFormatOptions, date: Date): string {
  try {
    return new Intl.DateTimeFormat(lang, options).format(date);
  } catch {
    return new Intl.DateTimeFormat('en', options).format(date);
  }
}

/**
 * "Repeat" switch for the personal Expense / Income forms. Off by default;
 * turned on it is monthly and added automatically (rent, salary), with
 * "Ask me first" for bills whose amount changes, like electricity: those wait
 * in the dashboard's To do card.
 */
@Component({
  selector: 'app-repeat-picker',
  standalone: true,
  imports: [NgIf, NgFor, TranslateModule, LucideAngularModule],
  templateUrl: './repeat-picker.component.html',
  styleUrls: ['./repeat-picker.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RepeatPickerComponent implements AfterViewChecked {
  private translate = inject(TranslateService);
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  /** Set when the user turns repeat on; cleared once the opened options are scrolled into view. */
  private revealPending = false;
  private formatService = inject(FormatService);

  /** null = doesn't repeat. */
  @Input() value: RepeatSettings | null = null;
  /** The entry's date: the pattern's anchor (weekday / day of month). */
  @Input() date = '';
  @Output() valueChange = new EventEmitter<RepeatSettings | null>();

  readonly iconRepeat = Repeat;
  readonly iconAuto = Zap;
  readonly iconAsk = BellRing;
  readonly frequencies: RecurringFrequency[] = ['weekly', 'monthly', 'yearly'];

  get summary(): string {
    return this.value ? describeRepeat(this.value.frequency, this.date, this.translate, this.formatService) : '';
  }

  frequencyKey(f: RecurringFrequency): string {
    return `RECURRING_FREQ_${f.toUpperCase()}`;
  }

  toggle(event: Event): void {
    const on = (event.target as HTMLInputElement).checked;
    this.revealPending = on;
    this.emit(on ? { frequency: 'monthly', mode: 'auto' } : null);
  }

  /**
   * Turning repeat on opens the frequency and mode choices below the switch,
   * usually past the bottom of the form behind the sticky Save button. Bring
   * them fully into view once they have rendered (the value comes back from
   * the parent, so the body exists only after its change detection).
   */
  ngAfterViewChecked(): void {
    if (!this.revealPending || !this.value) return;
    this.revealPending = false;
    const el = this.host.nativeElement;
    requestAnimationFrame(() => el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }

  setFrequency(frequency: RecurringFrequency): void {
    if (this.value) this.emit({ ...this.value, frequency });
  }

  setMode(mode: RecurringMode): void {
    if (this.value) this.emit({ ...this.value, mode });
  }

  private emit(value: RepeatSettings | null): void {
    this.value = value;
    this.valueChange.emit(value);
  }
}
