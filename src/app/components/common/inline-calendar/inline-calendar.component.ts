import {
  AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, EventEmitter, Input, OnDestroy, Output, ViewChild, inject,
} from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import flatpickr from 'flatpickr';
import type { Instance as FlatpickrInstance } from 'flatpickr/dist/types/instance';
import { Burmese } from 'flatpickr/dist/l10n/my';
import { FlatpickrMonthMenu, installFlatpickrMonthMenu } from '../../../utils/flatpickr-month-menu';

const MY_DIGITS = '၀၁၂၃၄၅၆၇၈၉';
const pad = (n: number) => String(n).padStart(2, '0');

/**
 * The inline calendar that full-screen add/edit sheets swap in place of
 * their form (same look as Expense / Budget / Income: the global
 * `.exp-date-picker-body` flatpickr theme in styles.css, Myanmar digits,
 * the custom month menu). The host sheet owns opening, closing and Android
 * Back; this only renders the calendar and reports the picked day.
 */
@Component({
  selector: 'app-inline-calendar',
  standalone: true,
  template: `<div class="exp-date-picker-body"><div #container></div></div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InlineCalendarComponent implements AfterViewInit, OnDestroy {
  /** yyyy-MM-dd */
  @Input() value: string | null | undefined = '';
  @Input() min: string | null | undefined = null;
  @Input() max: string | null | undefined = null;
  @Output() dateChange = new EventEmitter<string>();

  @ViewChild('container', { static: true }) private container!: ElementRef<HTMLElement>;

  private translate = inject(TranslateService);
  private fp: FlatpickrInstance | null = null;
  private monthMenu: FlatpickrMonthMenu | null = null;

  ngAfterViewInit(): void {
    const input = document.createElement('input');
    input.type = 'text';
    input.style.display = 'none';
    this.container.nativeElement.appendChild(input);

    const lang = this.translate.currentLang || this.translate.getDefaultLang();
    const isMy = lang === 'my';
    this.fp = flatpickr(input, {
      inline: true,
      defaultDate: this.value || undefined,
      minDate: this.min || undefined,
      maxDate: this.max || undefined,
      disableMobile: true,
      locale: isMy ? Burmese : 'default',
      onReady: (_dates, _str, instance) => {
        this.monthMenu = installFlatpickrMonthMenu(instance as FlatpickrInstance);
      },
      onMonthChange: () => this.monthMenu?.sync(),
      onDayCreate: (_dates, _str, _fp, dayElem) => {
        if (!isMy) return;
        dayElem.textContent = (dayElem.textContent ?? '').replace(/\d/g, (d: string) => MY_DIGITS[+d]);
      },
      onChange: (dates) => {
        const d = dates[0];
        if (!d) return;
        this.dateChange.emit(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
      },
    }) as unknown as FlatpickrInstance;
  }

  ngOnDestroy(): void {
    this.monthMenu?.destroy();
    this.monthMenu = null;
    this.fp?.destroy();
    this.fp = null;
  }
}
