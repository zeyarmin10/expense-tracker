import { Injectable, NgZone, inject } from '@angular/core';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { AndroidBiometryStrength, BiometricAuth } from '@aparajita/capacitor-biometric-auth';
import { TranslateService } from '@ngx-translate/core';
import { BehaviorSubject } from 'rxjs';
import { AuthService } from './auth';

const ENABLED_KEY = 'kw.appLock';
/**
 * Coming back sooner than this doesn't ask again. The camera, the share
 * sheet and Google sign-in all send the app to the background for a moment,
 * and asking after each of those would make the lock unusable.
 */
const RELOCK_AFTER_MS = 60_000;

export type AppLockToggleResult = 'ok' | 'no-device-lock' | 'cancelled';

/**
 * Optional app lock: the phone's own fingerprint, face or screen-lock PIN
 * guards Kyat Wise when it opens and when it comes back after a minute away.
 *
 * It is a device setting (localStorage, read synchronously so the lock is up
 * before the first frame on a cold start), not a profile setting: a lock only
 * means something on the phone that has the biometrics. Logging out turns it
 * off. Native only; on the web the setting is hidden.
 */
@Injectable({ providedIn: 'root' })
export class AppLockService {
  private authService = inject(AuthService);
  private translate = inject(TranslateService);
  private zone = inject(NgZone);

  readonly isSupported = Capacitor.isNativePlatform();
  private readonly enabled$ = new BehaviorSubject<boolean>(this.isSupported && this.readEnabled());
  /** True while the lock screen covers the app. Starts locked when the lock is on. */
  readonly locked$ = new BehaviorSubject<boolean>(this.enabled$.value);

  private started = false;
  private backgroundAt: number | null = null;
  /**
   * The phone-PIN fallback opens a separate Android activity, which pauses
   * and resumes the app. Those events must not count as leaving the app.
   */
  private authenticating = false;

  get enabled(): boolean {
    return this.enabled$.value;
  }

  get locked(): boolean {
    return this.locked$.value;
  }

  /** Call once at app start. */
  init(): void {
    if (!this.isSupported || this.started) return;
    this.started = true;

    void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      this.zone.run(() => this.onAppState(isActive));
    });

    // No signed-in user means there is nothing to protect, and the login
    // page must stay reachable. A stale flag from a crashed logout is
    // cleared here too.
    this.authService.currentUser$.subscribe(user => {
      if (!user) this.zone.run(() => this.turnOff());
    });
    this.authService.logoutSuccess$.subscribe(() => this.zone.run(() => this.turnOff()));

    if (this.locked) void this.unlock();
  }

  /** Ask for the fingerprint, face or phone PIN. Resolves true when unlocked. */
  async unlock(): Promise<boolean> {
    if (!this.locked) return true;
    const result = await this.authenticate();
    if (result === 'no-device-lock') {
      // The phone's screen lock was removed: the lock can't be passed any
      // more, so turn it off rather than shut the user out of their data.
      this.zone.run(() => this.turnOff());
      return true;
    }
    if (result === 'ok') this.zone.run(() => this.locked$.next(false));
    return result === 'ok';
  }

  /** Turn the lock on or off. Both ask for the biometric first. */
  async setEnabled(enabled: boolean): Promise<AppLockToggleResult> {
    if (!this.isSupported || enabled === this.enabled) return 'ok';
    const result = await this.authenticate();
    if (result !== 'ok') return result;
    this.zone.run(() => {
      this.writeEnabled(enabled);
      this.enabled$.next(enabled);
    });
    return 'ok';
  }

  private onAppState(isActive: boolean): void {
    if (!this.enabled || this.authenticating) return;
    if (!isActive) {
      this.backgroundAt = Date.now();
      return;
    }
    const away = this.backgroundAt === null ? 0 : Date.now() - this.backgroundAt;
    this.backgroundAt = null;
    if (away >= RELOCK_AFTER_MS) {
      this.locked$.next(true);
      void this.unlock();
    }
  }

  private async authenticate(): Promise<AppLockToggleResult> {
    if (this.authenticating) return 'cancelled';
    this.authenticating = true;
    try {
      const check = await BiometricAuth.checkBiometry();
      if (!check.deviceIsSecure) return 'no-device-lock';
      await BiometricAuth.authenticate({
        reason: this.translate.instant('APP_LOCK_REASON'),
        cancelTitle: this.translate.instant('CANCEL_BUTTON'),
        allowDeviceCredential: true,
        androidTitle: this.translate.instant('APP_LOCK_REASON'),
        androidConfirmationRequired: false,
        androidBiometryStrength: AndroidBiometryStrength.weak,
      });
      return 'ok';
    } catch {
      return 'cancelled';
    } finally {
      this.authenticating = false;
      this.backgroundAt = null;
    }
  }

  private turnOff(): void {
    this.writeEnabled(false);
    if (this.enabled$.value) this.enabled$.next(false);
    if (this.locked$.value) this.locked$.next(false);
  }

  private readEnabled(): boolean {
    try {
      return localStorage.getItem(ENABLED_KEY) === '1';
    } catch {
      return false;
    }
  }

  private writeEnabled(enabled: boolean): void {
    try {
      if (enabled) localStorage.setItem(ENABLED_KEY, '1');
      else localStorage.removeItem(ENABLED_KEY);
    } catch {
      // Storage unavailable: the lock simply won't survive a restart.
    }
  }
}
