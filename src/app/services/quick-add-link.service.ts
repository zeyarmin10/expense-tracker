import { Injectable, NgZone, inject } from '@angular/core';
import { Router } from '@angular/router';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { TranslateService } from '@ngx-translate/core';
import { startWith } from 'rxjs/operators';

const HANDLED_LAUNCH_KEY = 'kw.handledLaunchUrl';

/**
 * Handles the home-screen quick-add widget's links:
 * kyatwise://add/expense, kyatwise://add/income and kyatwise://add/home.
 * Expense and Income open their page with ?add=<timestamp>, which opens the add form.
 *
 * Also mirrors the app language into Capacitor Preferences ("appLanguage"),
 * where the native widget reads it for its button labels.
 */
@Injectable({ providedIn: 'root' })
export class QuickAddLinkService {
  private router = inject(Router);
  private zone = inject(NgZone);
  private translate = inject(TranslateService);

  private started = false;
  private lastUrl = '';
  private lastAt = 0;

  /** Call once at app start, before the first navigation settles (cold start from the widget). */
  init(): void {
    if (this.started || !Capacitor.isNativePlatform()) return;
    this.started = true;

    this.translate.onLangChange.pipe(startWith(null)).subscribe(event => {
      const lang = event?.lang || this.translate.currentLang;
      if (lang) Preferences.set({ key: 'appLanguage', value: lang }).catch(() => {});
    });

    void CapacitorApp.addListener('appUrlOpen', ({ url }) => this.handle(url));
    // Cold start: the link that launched the app doesn't come as an appUrlOpen
    // event. getLaunchUrl() keeps returning it for the life of the process, so
    // a WebView reload would open the form again: remember it for the session
    // (sessionStorage dies with the process, so the next cold start is fresh).
    CapacitorApp.getLaunchUrl()
      .then(launch => {
        const url = launch?.url;
        if (!url || this.readHandledLaunch() === url) return;
        this.writeHandledLaunch(url);
        this.handle(url);
      })
      .catch(() => {});
  }

  private readHandledLaunch(): string | null {
    try {
      return sessionStorage.getItem(HANDLED_LAUNCH_KEY);
    } catch {
      return null;
    }
  }

  private writeHandledLaunch(url: string): void {
    try {
      sessionStorage.setItem(HANDLED_LAUNCH_KEY, url);
    } catch {
      // Without storage a reload may reopen the form once; harmless.
    }
  }

  private handle(url: string): void {
    const match = /^kyatwise:\/\/add\/(expense|income|home)\b/.exec(url || '');
    if (!match) return;
    // A cold start can report the same link both ways; act on it once.
    const now = Date.now();
    if (url === this.lastUrl && now - this.lastAt < 3000) return;
    this.lastUrl = url;
    this.lastAt = now;

    const target = match[1];
    this.zone.run(() => {
      if (target === 'home') {
        void this.router.navigate(['/dashboard']);
        return;
      }
      // A fresh value each time, so a second tap while already on the page
      // still changes the query param and opens the form again.
      void this.router.navigate([target === 'expense' ? '/expense' : '/profit'], { queryParams: { add: now } });
    });
  }
}
