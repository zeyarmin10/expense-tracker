import {
  Component, Input, Output, EventEmitter, Self, Optional,
  HostListener, ElementRef, OnDestroy, inject,
} from '@angular/core';
import { ControlValueAccessor, NgControl } from '@angular/forms';
import { CommonModule } from '@angular/common';
import { LucideAngularModule, CalendarDays, X } from 'lucide-angular';
import { TranslateService } from '@ngx-translate/core';
import flatpickr from 'flatpickr';
import type { Instance } from 'flatpickr/dist/types/instance';
import { Burmese } from 'flatpickr/dist/l10n/my';
import { FlatpickrMonthMenu, installFlatpickrMonthMenu } from '../../../utils/flatpickr-month-menu';

import { SwipeToCloseDirective } from '../../../directives/swipe-to-close.directive';
function pad(n: number): string { return String(n).padStart(2, '0'); }

const MONTHS_EN = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const MONTHS_MY = ['ဇန်','ဖေ','မတ်','ဧပြီ','မေ','ဇွန်','ဇူ','သြ','စက်','အောက်','နို','ဒီ'];
const MY_DIGITS = '၀၁၂၃၄၅၆၇၈၉';
function toMy(n: number): string { return String(n).replace(/\d/g, d => MY_DIGITS[+d]); }

const MOBILE_BP = 768;

@Component({
  selector: 'app-date-input',
  standalone: true,
  imports: [SwipeToCloseDirective, CommonModule, LucideAngularModule],
  templateUrl: './date-input.component.html',
  styleUrls: ['./date-input.component.css'],
})
export class DateInputComponent implements ControlValueAccessor, OnDestroy {
  @Input() label = '';
  @Input() inputId = '';
  @Input() min = '';
  @Input() max = '';

  /** Fires whenever the date picker opens/closes — lets an ancestor (e.g. a
   *  parent modal) react without depending on CSS :has() browser support. */
  @Output() openedChange = new EventEmitter<boolean>();

  value = '';
  isDisabled = false;

  private _isOpen = false;
  get isOpen(): boolean { return this._isOpen; }
  set isOpen(val: boolean) {
    if (this._isOpen === val) return;
    this._isOpen = val;
    this.openedChange.emit(val);
  }
  isMobile = typeof window !== 'undefined' ? window.innerWidth < MOBILE_BP : true;
  isClosing = false;
  private closeTimer: number | null = null;

  panelTop = 0;
  panelLeft = 0;
  panelWidth = 0;
  panelBottom = 0;
  panelAbove = false;

  readonly iconCalendar = CalendarDays;
  readonly iconX = X;

  private fp: Instance | null = null;
  private monthMenu: FlatpickrMonthMenu | null = null;
  private translate = inject(TranslateService);
  private onChange: (val: string) => void = () => {};
  private onTouched: () => void = () => {};

  constructor(
    @Self() @Optional() public ngControl: NgControl,
    private elRef: ElementRef,
  ) {
    if (ngControl) ngControl.valueAccessor = this;
  }

  get isControlInvalid(): boolean {
    return !!(this.ngControl?.invalid && this.ngControl?.touched);
  }

  get displayDate(): string {
    if (!this.value) return '';
    const [y, m, d] = this.value.split('-').map(Number);
    const lang = this.translate.currentLang || this.translate.getDefaultLang();
    if (lang === 'my') return `${toMy(d)} ${MONTHS_MY[m - 1]} ${toMy(y)}`;
    return `${MONTHS_EN[m - 1]} ${d}, ${y}`;
  }

  open(): void {
    // Guard against a repeat tap re-entering open() before the sheet has
    // rendered — that pushed a second history entry per tap, and closing
    // (which pops exactly one entry per close()) could never fully unwind
    // it, leaving isOpen effectively stuck open.
    if (this.isDisabled || this.isOpen || this.isClosing) return;
    if (!this.isMobile) this.calcPanelPos();
    else history.pushState(null, '');
    this.isOpen = true;
    setTimeout(() => this.initFlatpickr(), 0);
  }

  close(fromHistory = false): void {
    if (!this.isOpen) return;
    // Set isOpen synchronously here rather than waiting on the popstate
    // that history.back() below is expected to trigger — that round trip
    // wasn't always resolving (e.g. when nested inside another component
    // that also reacts to popstate/history), leaving isOpen stuck true
    // and the sheet/backdrop stuck on screen with nothing closing it.
    this.isOpen = false;
    this.isClosing = true;
    this.onTouched();
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.closeTimer = window.setTimeout(() => {
      this.isClosing = false;
      this.destroyFlatpickr();
      this.closeTimer = null;
    }, 300);
    if (this.isMobile && !fromHistory) {
      // Pop the entry pushed in open() purely for history-stack hygiene
      // (so the device back button/gesture doesn't later land on a stale,
      // do-nothing entry) — correctness no longer depends on this firing.
      history.back();
    }
  }

  private initFlatpickr(): void {
    if (this.fp) return;
    const container = this.elRef.nativeElement.querySelector('.fp-container') as HTMLElement | null;
    if (!container) return;

    const input = document.createElement('input');
    input.type = 'text';
    input.style.display = 'none';
    container.appendChild(input);

    const lang = this.translate.currentLang || this.translate.getDefaultLang();
    const isMy = lang === 'my';

    const applyYearOverlay = (picker: Instance | null = this.fp) => {
      if (!picker) return;
      const yearInput = picker?.calendarContainer?.querySelector('.cur-year') as HTMLInputElement | null;
      if (!yearInput) return;
      const wrapper = yearInput.parentElement;
      if (!wrapper) return;
      wrapper.querySelector('.fp-my-year')?.remove();
      yearInput.style.removeProperty('color');
    };

    this.fp = flatpickr(input, {
      inline: true,
      defaultDate: this.value || undefined,
      minDate: this.min || undefined,
      maxDate: this.max || undefined,
      disableMobile: true,
      locale: isMy ? Burmese : undefined,
      onDayCreate: (_dArr, _dStr, _fp, dayElem) => {
        if (!isMy) return;
        dayElem.textContent = (dayElem.textContent ?? '').replace(/\d/g, (d: string) => MY_DIGITS[+d]);
      },
      onReady: (_dates, _dateStr, instance) => {
        this.monthMenu = installFlatpickrMonthMenu(instance as Instance);
        applyYearOverlay(instance as Instance);
        setTimeout(() => applyYearOverlay(instance as Instance), 0);
      },
      onMonthChange: () => {
        this.monthMenu?.sync();
        applyYearOverlay();
      },
      onYearChange: () => applyYearOverlay(),
      onChange: (dates) => {
        if (!dates[0]) return;
        const d = dates[0];
        const str = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        this.value = str;
        this.onChange(str);
        this.onTouched();
        this.close();
      },
    }) as unknown as Instance;
  }

  private destroyFlatpickr(): void {
    this.monthMenu?.destroy();
    this.monthMenu = null;
    if (this.fp) {
      this.fp.destroy();
      this.fp = null;
    }
  }

  ngOnDestroy(): void {
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.destroyFlatpickr();
  }

  private calcPanelPos(): void {
    const trigger = this.elRef.nativeElement.querySelector('.di-trigger') as HTMLElement;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const estimatedH = 320;
    this.panelLeft = rect.left;
    this.panelWidth = Math.max(rect.width, 300);
    if (spaceBelow < estimatedH && rect.top > spaceBelow) {
      this.panelAbove = true;
      this.panelBottom = window.innerHeight - rect.top + 4;
      this.panelTop = 0;
    } else {
      this.panelAbove = false;
      this.panelTop = rect.bottom + 4;
      this.panelBottom = 0;
    }
  }

  @HostListener('window:resize')
  onResize(): void {
    const nowMobile = window.innerWidth < MOBILE_BP;
    if (nowMobile === this.isMobile) return;
    if (this.isOpen) { this.destroyFlatpickr(); this.isOpen = false; if (this.isMobile) history.back(); }
    this.isMobile = nowMobile;
  }

  @HostListener('window:popstate')
  onPopState(): void {
    if (this.isOpen && this.isMobile) this.close(true);
  }

  @HostListener('document:keydown.escape')
  onEscape(): void { if (this.isOpen) this.close(); }

  writeValue(val: string): void { this.value = val ?? ''; }
  registerOnChange(fn: (val: string) => void): void { this.onChange = fn; }
  registerOnTouched(fn: () => void): void { this.onTouched = fn; }
  setDisabledState(isDisabled: boolean): void { this.isDisabled = isDisabled; }
}
