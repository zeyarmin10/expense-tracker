import { provideZoneChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TEST_PROVIDERS } from './testing/test-providers';

import { App } from './app';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideZoneChangeDetection(), ...TEST_PROVIDERS]
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('should expose the app title', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app.title).toBe('Kyat Wise');
  });

  it('shows the cached space name for a pending change from another space', () => {
    const app = TestBed.createComponent(App).componentInstance;
    const name = (app as any).getSyncOperationSpaceName(
      { path: 'space_data/shop-1/incomes/sale-1' },
      { 'shop-1': { id: 'shop-1', type: 'group', name: 'North Shop' } },
      { uid: 'seller', currentSpaceName: 'South Shop' },
    );
    expect(name).toBe('North Shop');
  });

  describe('welcome tour guard', () => {
    const staleProfile = { uid: 'u1', hasSeenWelcomeTour: false } as any;

    beforeEach(() => {
      spyOnProperty(window, 'innerWidth').and.returnValue(400);
    });

    it('shows the tour for a new profile on mobile', () => {
      const app = TestBed.createComponent(App).componentInstance as any;
      app.maybeShowWelcomeTour(staleProfile, true);
      expect(app.showWelcomeTour).toBeTrue();
    });

    it('does not re-show after the user finished/skipped, even if the profile is still stale (offline)', () => {
      const app = TestBed.createComponent(App).componentInstance as any;
      app.maybeShowWelcomeTour(staleProfile, true);
      app.onWelcomeTourClosed(true);
      expect(app.showWelcomeTour).toBeFalse();
      // Profile / navbar re-emit with the same stale value (route change,
      // network flap) — the tour must stay closed.
      app.maybeShowWelcomeTour(staleProfile, true);
      app.maybeShowWelcomeTour({ ...staleProfile }, true);
      expect(app.showWelcomeTour).toBeFalse();
    });

    it('can show again after a layout-only close (not completed)', () => {
      const app = TestBed.createComponent(App).componentInstance as any;
      app.maybeShowWelcomeTour(staleProfile, true);
      app.onWelcomeTourClosed(false);
      app.maybeShowWelcomeTour(staleProfile, true);
      expect(app.showWelcomeTour).toBeTrue();
    });
  });
});
