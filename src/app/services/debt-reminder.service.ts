import { Injectable, NgZone, inject } from '@angular/core';
import { Router } from '@angular/router';
import { Capacitor } from '@capacitor/core';
import { LocalNotifications, LocalNotificationSchema } from '@capacitor/local-notifications';
import { TranslateService } from '@ngx-translate/core';
import { BehaviorSubject, combineLatest, firstValueFrom, from, of } from 'rxjs';
import { debounceTime, distinctUntilChanged, map, startWith, switchMap } from 'rxjs/operators';
import { AuthService } from './auth';
import { DebtService, DebtView } from './debt.service';
import { FormatService } from './format.service';
import { isPersonalContext } from './user-data';

/** Local time the reminder fires on the due date. */
const REMINDER_HOUR = 9;
/** Android keeps at most ~500 alarms per app; the nearest few are plenty. */
const MAX_REMINDERS = 40;
const ENABLED_KEY = 'kw.debtRemindersEnabled';
const SCHEDULED_KEY = 'kw.debtReminderIds';
const NOTIFICATION_KIND = 'debtDue';

/**
 * Due-date reminders for open debts, as local notifications on the phone.
 * They are scheduled on the device (not pushed by the server), so they fire
 * offline too and never send anyone's debts to a server.
 *
 * The full set is rebuilt whenever the debts, the language or the setting
 * change: cancel what this service scheduled before, then schedule each open
 * debt's due date at 09:00. Native only; on the web this does nothing.
 */
@Injectable({ providedIn: 'root' })
export class DebtReminderService {
  private authService = inject(AuthService);
  private debtService = inject(DebtService);
  private formatService = inject(FormatService);
  private translate = inject(TranslateService);
  private router = inject(Router);
  private zone = inject(NgZone);

  readonly isSupported = Capacitor.isNativePlatform();
  private readonly enabled$ = new BehaviorSubject<boolean>(this.readEnabled());
  /** Bumped when permission is granted, so an unchanged plan is scheduled again. */
  private readonly refresh$ = new BehaviorSubject<number>(0);
  private started = false;
  /** Serialises rebuilds so a slow one can't cancel what a newer one scheduled. */
  private queue: Promise<void> = Promise.resolve();

  get enabled(): boolean {
    return this.enabled$.value;
  }

  /** Call once at app start: the tap listener must exist before a cold start from a notification. */
  init(): void {
    if (!this.isSupported || this.started) return;
    this.started = true;

    void LocalNotifications.addListener('localNotificationActionPerformed', event => {
      const extra = event.notification.extra as { kind?: string; debtId?: string } | undefined;
      if (extra?.kind !== NOTIFICATION_KIND || !extra.debtId) return;
      this.zone.run(() => void this.router.navigate(['/debts'], { queryParams: { debt: extra.debtId } }));
    });

    combineLatest([
      this.authService.userProfile$,
      this.enabled$,
      this.translate.onLangChange.pipe(startWith(null)),
      this.refresh$,
    ]).pipe(
      switchMap(([profile, enabled, langEvent, token]) => {
        const lang = langEvent?.lang || this.translate.currentLang || '';
        const none = { debts: [] as DebtView[], currency: '', lang, token };
        // Logged out: nothing of theirs should stay scheduled on this phone.
        if (!profile?.uid) return of(none);
        // In a group space the debts aren't loaded; keep what is scheduled.
        if (!isPersonalContext(profile)) return of(null);
        if (!enabled) return of(none);
        return this.debtService.views$.pipe(
          map(debts => ({ debts, currency: profile.currency || 'MMK', lang, token })),
        );
      }),
      // A save fires several emissions in a row (local write, server echo).
      debounceTime(400),
      distinctUntilChanged((a, b) => JSON.stringify(a) === JSON.stringify(b)),
      switchMap(plan => (plan ? from(this.enqueue(() => this.rebuild(plan.debts, plan.currency))) : of(null))),
    ).subscribe();
  }

  async setEnabled(enabled: boolean): Promise<boolean> {
    if (enabled && !(await this.ensurePermission())) return false;
    try {
      localStorage.setItem(ENABLED_KEY, enabled ? '1' : '0');
    } catch {
      // Storage unavailable: the setting just won't survive a restart.
    }
    this.enabled$.next(enabled);
    return true;
  }

  /**
   * Asks for notification permission at the moment it makes sense: the user
   * has just set a due date. Quietly does nothing if they said no before.
   */
  async ensurePermission(): Promise<boolean> {
    if (!this.isSupported) return false;
    try {
      let { display } = await LocalNotifications.checkPermissions();
      if (display === 'prompt' || display === 'prompt-with-rationale') {
        ({ display } = await LocalNotifications.requestPermissions());
      }
      if (display === 'granted') this.refresh$.next(this.refresh$.value + 1);
      return display === 'granted';
    } catch {
      return false;
    }
  }

  async permissionDenied(): Promise<boolean> {
    if (!this.isSupported) return false;
    try {
      return (await LocalNotifications.checkPermissions()).display === 'denied';
    } catch {
      return false;
    }
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(task, task).catch(error => console.error('Debt reminders:', error));
    return this.queue;
  }

  private async rebuild(debts: DebtView[], currency: string): Promise<void> {
    const previous = this.readScheduledIds();
    if (previous.length) {
      await LocalNotifications.cancel({ notifications: previous.map(id => ({ id })) });
    }
    const notifications = await this.build(debts, currency);
    // Without permission scheduling fails; ask only from a user action.
    if (notifications.length && (await LocalNotifications.checkPermissions()).display === 'granted') {
      await LocalNotifications.schedule({ notifications });
      this.writeScheduledIds(notifications.map(n => n.id));
    } else {
      this.writeScheduledIds([]);
    }
  }

  private async build(debts: DebtView[], currency: string): Promise<LocalNotificationSchema[]> {
    const now = Date.now();
    const usedIds = new Set<number>();
    // get() (not instant()) waits for the language file on a cold start, so
    // a reminder never goes out with a raw translation key as its text.
    const t = (key: string, params: object) => firstValueFrom(this.translate.get(key, params));
    const planned = debts
      .filter(d => !d.settled && !!d.dueDate)
      .map(d => ({ debt: d, at: this.fireTime(d.dueDate!) }))
      .filter(({ at }) => at.getTime() > now)
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .slice(0, MAX_REMINDERS)
      .map(({ debt, at }) => {
        const amount = this.formatService.formatAmountWithSymbol(debt.remaining, currency);
        const params = { name: debt.personName, amount };
        let id = this.notificationId(debt.id);
        while (usedIds.has(id)) id = (id % 2_000_000_000) + 1;
        usedIds.add(id);
        return { id, debt, at, params };
      });
    return Promise.all(planned.map(async ({ id, debt, at, params }) => {
      const lent = debt.direction === 'lent';
      return {
        id,
        title: await t(lent ? 'DEBT_REMINDER_LENT_TITLE' : 'DEBT_REMINDER_BORROWED_TITLE', params),
        body: await t(lent ? 'DEBT_REMINDER_LENT_BODY' : 'DEBT_REMINDER_BORROWED_BODY', params),
        schedule: { at, allowWhileIdle: true },
        // Inexact is fine for a 09:00 nudge. With the default (exact) the
        // plugin opens Android's "Alarms & reminders" settings instead of
        // scheduling, and the app doesn't request that permission at all.
        isExactNotification: false,
        extra: { kind: NOTIFICATION_KIND, debtId: debt.id },
      } as LocalNotificationSchema;
    }));
  }

  private fireTime(dueDate: string): Date {
    const [y, m, d] = dueDate.split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1, REMINDER_HOUR, 0, 0, 0);
  }

  /** Stable positive 31-bit id per debt (Android needs an int). */
  private notificationId(debtId: string): number {
    let hash = 0;
    for (let i = 0; i < debtId.length; i++) hash = (hash * 31 + debtId.charCodeAt(i)) | 0;
    return (Math.abs(hash) % 2_000_000_000) + 1;
  }

  private readEnabled(): boolean {
    try {
      return localStorage.getItem(ENABLED_KEY) !== '0';
    } catch {
      return true;
    }
  }

  private readScheduledIds(): number[] {
    try {
      const ids = JSON.parse(localStorage.getItem(SCHEDULED_KEY) || '[]');
      return Array.isArray(ids) ? ids.filter(id => Number.isInteger(id)) : [];
    } catch {
      return [];
    }
  }

  private writeScheduledIds(ids: number[]): void {
    try {
      localStorage.setItem(SCHEDULED_KEY, JSON.stringify(ids));
    } catch {
      // Next rebuild then can't cancel these; they still point at real debts.
    }
  }
}
