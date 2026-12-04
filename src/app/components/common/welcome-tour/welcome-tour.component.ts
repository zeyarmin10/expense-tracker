import { Component, EventEmitter, HostListener, Input, OnChanges, OnDestroy, OnInit, Output, SimpleChanges, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { TranslateModule } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { LucideAngularModule, ArrowRight, Check } from 'lucide-angular';
import { Capacitor } from '@capacitor/core';
import { AuthService } from '../../../services/auth';
import { UserDataService } from '../../../services/user-data';
import { NetworkService } from '../../../services/network.service';

interface TourStep {
  targetId: string;
  shape: 'circle' | 'rect';
  titleKey: string;
  descKey: string;
}

interface SpotlightRect {
  x: number;
  y: number;
  width: number;
  height: number;
  // Corner radius — equal to half of width/height for a "circle" step, or a
  // fixed value for a "rect" step. Always rendered as a single persistent
  // <rect rx> (never swapped for a <circle>) so consecutive steps — even
  // ones that change shape, like a circular FAB into a rounded nav item —
  // morph their corner radius smoothly instead of the shape snapping.
  rx: number;
}

@Component({
  selector: 'app-welcome-tour',
  standalone: true,
  imports: [CommonModule, TranslateModule, LucideAngularModule],
  templateUrl: './welcome-tour.component.html',
  styleUrls: ['./welcome-tour.component.css'],
})
export class WelcomeTourComponent implements OnInit, OnChanges, OnDestroy {
  private authService = inject(AuthService);
  private userDataService = inject(UserDataService);
  private networkService = inject(NetworkService);

  // Emits `true` when the user finished/skipped the tour (it must not be
  // shown again), `false` when it was only closed for layout reasons.
  @Output() closed = new EventEmitter<boolean>();

  // A group space with the mini inventory enabled swaps the bottom nav's
  // Income / Expense / Budget tabs for Sales / Purchase / Inventory (see
  // app.html), so the default steps' targets don't exist there and the tour
  // would fall back to a detached, centered tooltip describing tabs the user
  // can't see. inventoryEnabled$ can also resolve after the tour opens, so
  // this may flip while a step is showing.
  @Input() shopMode = false;

  readonly iconArrowRight = ArrowRight;
  readonly iconCheck = Check;

  private readonly SPOTLIGHT_PADDING = 8;
  private readonly TOOLTIP_WIDTH = 300;
  private readonly TOOLTIP_MARGIN = 16;
  private readonly VIEWPORT_PADDING = 12;
  private readonly MAX_LOCATE_ATTEMPTS = 20;
  private locateTimeout: ReturnType<typeof setTimeout> | null = null;

  private readonly defaultSteps: TourStep[] = [
    { targetId: 'tour-space-switcher', shape: 'circle', titleKey: 'TOUR_SPACE_TITLE', descKey: 'TOUR_SPACE_DESC' },
    { targetId: 'tour-nav-dashboard', shape: 'rect', titleKey: 'TOUR_DASHBOARD_TITLE', descKey: 'TOUR_DASHBOARD_DESC' },
    { targetId: 'tour-nav-income', shape: 'rect', titleKey: 'TOUR_INCOME_TITLE', descKey: 'TOUR_INCOME_DESC' },
    { targetId: 'tour-nav-add', shape: 'rect', titleKey: 'TOUR_ADD_TITLE', descKey: 'TOUR_ADD_DESC' },
    { targetId: 'tour-nav-budget', shape: 'rect', titleKey: 'TOUR_BUDGET_TITLE', descKey: 'TOUR_BUDGET_DESC' },
    { targetId: 'tour-nav-more', shape: 'rect', titleKey: 'TOUR_MORE_TITLE', descKey: 'TOUR_MORE_DESC' },
  ];

  // Same length and order as defaultSteps, so a late shopMode flip keeps the
  // user on the equivalent step instead of jumping.
  private readonly shopSteps: TourStep[] = [
    { targetId: 'tour-space-switcher', shape: 'circle', titleKey: 'TOUR_SPACE_TITLE', descKey: 'TOUR_SHOP_SPACE_DESC' },
    { targetId: 'tour-nav-dashboard', shape: 'rect', titleKey: 'TOUR_DASHBOARD_TITLE', descKey: 'TOUR_SHOP_DASHBOARD_DESC' },
    { targetId: 'tour-nav-sales', shape: 'rect', titleKey: 'TOUR_SALES_TITLE', descKey: 'TOUR_SALES_DESC' },
    { targetId: 'tour-nav-purchase', shape: 'rect', titleKey: 'TOUR_PURCHASE_TITLE', descKey: 'TOUR_PURCHASE_DESC' },
    { targetId: 'tour-nav-summary', shape: 'rect', titleKey: 'TOUR_INVENTORY_TITLE', descKey: 'TOUR_INVENTORY_DESC' },
    { targetId: 'tour-nav-more', shape: 'rect', titleKey: 'TOUR_MORE_TITLE', descKey: 'TOUR_SHOP_MORE_DESC' },
  ];

  get steps(): TourStep[] {
    return this.shopMode ? this.shopSteps : this.defaultSteps;
  }

  currentStep = 0;
  isFinishing = false;
  spotlight: SpotlightRect | null = null;
  placement: 'above' | 'below' = 'below';
  tooltipStyle: { [key: string]: string } = {};
  readonly tooltipWidth = this.TOOLTIP_WIDTH;

  get isLastStep(): boolean {
    return this.currentStep === this.steps.length - 1;
  }

  ngOnInit(): void {
    this.locate();
  }

  ngOnChanges(changes: SimpleChanges): void {
    const change = changes['shopMode'];
    if (change && !change.firstChange) {
      this.currentStep = Math.min(this.currentStep, this.steps.length - 1);
      this.locate();
    }
  }

  ngOnDestroy(): void {
    if (this.locateTimeout !== null) {
      clearTimeout(this.locateTimeout);
    }
  }

  @HostListener('window:resize')
  onResize(): void {
    // The tour only targets the mobile topbar / bottom-nav; crossing into
    // the desktop layout (≥ 992px) hides them all, so close rather than
    // spotlight collapsed rects. Not marked as seen — the next mobile
    // visit shows the tour again.
    if (window.innerWidth >= 992) {
      this.closed.emit(false);
      return;
    }
    this.locate();
  }

  trackByStep(index: number): number {
    return index;
  }

  goToStep(index: number): void {
    this.currentStep = index;
    this.locate();
  }

  back(): void {
    if (this.currentStep > 0) {
      this.currentStep--;
      this.locate();
    }
  }

  next(): void {
    if (this.isLastStep) {
      this.finish();
      return;
    }
    this.currentStep++;
    this.locate();
  }

  skip(): void {
    this.finish();
  }

  /** Android hardware Back: previous step, or skip on the first one. */
  handleBackButton(): void {
    if (this.currentStep > 0) {
      this.back();
    } else {
      this.skip();
    }
  }

  /**
   * Finds this step's real DOM target and computes the spotlight cutout +
   * tooltip position from its live bounding rect. The target may not be
   * mounted yet the instant this component appears (e.g. the space-switcher
   * resolves its own profile/space data asynchronously), so retry briefly
   * before giving up and falling back to a plain centered tooltip.
   */
  private locate(attempt = 0): void {
    if (this.locateTimeout !== null) {
      clearTimeout(this.locateTimeout);
      this.locateTimeout = null;
    }

    const step = this.steps[this.currentStep];
    const el = document.getElementById(step.targetId);

    if (!el || !this.isUsableTarget(el)) {
      if (attempt < this.MAX_LOCATE_ATTEMPTS) {
        this.locateTimeout = setTimeout(() => this.locate(attempt + 1), 120);
      } else {
        // Target never resolved — fall back to a centered tooltip instead
        // of leaving it unpositioned (which would render off-screen behind
        // the fallback backdrop with no visible way to dismiss it).
        this.spotlight = null;
        this.tooltipStyle = {
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
        };
      }
      return;
    }

    const rect = el.getBoundingClientRect();
    const pad = this.SPOTLIGHT_PADDING;

    if (step.shape === 'circle') {
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const r = Math.max(rect.width, rect.height) / 2 + pad;
      this.spotlight = { x: cx - r, y: cy - r, width: r * 2, height: r * 2, rx: r };
    } else {
      this.spotlight = {
        x: rect.left - pad,
        y: rect.top - pad,
        width: rect.width + pad * 2,
        height: rect.height + pad * 2,
        rx: 14,
      };
    }

    this.computeTooltipPosition(rect);
  }

  private isUsableTarget(el: HTMLElement): boolean {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return (
      rect.width >= 8 &&
      rect.height >= 8 &&
      style.display !== 'none' &&
      style.visibility !== 'hidden' &&
      Number(style.opacity || '1') > 0 &&
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < window.innerHeight &&
      rect.left < window.innerWidth
    );
  }

  private computeTooltipPosition(rect: DOMRect): void {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const spaceBelow = vh - rect.bottom;
    const spaceAbove = rect.top;
    this.placement = spaceBelow >= 200 || spaceBelow >= spaceAbove ? 'below' : 'above';

    const centerX = rect.left + rect.width / 2;
    let left = centerX - this.TOOLTIP_WIDTH / 2;
    left = Math.max(this.VIEWPORT_PADDING, Math.min(left, vw - this.TOOLTIP_WIDTH - this.VIEWPORT_PADDING));

    this.tooltipStyle = this.placement === 'below'
      ? { top: `${rect.bottom + this.TOOLTIP_MARGIN}px`, left: `${left}px` }
      : { bottom: `${vh - rect.top + this.TOOLTIP_MARGIN}px`, left: `${left}px` };
  }

  private async finish(): Promise<void> {
    if (this.isFinishing) return;
    this.isFinishing = true;
    this.closed.emit(true);
    try {
      const user = await firstValueFrom(this.authService.currentUser$);
      if (!user) return;
      const changes = { hasSeenWelcomeTour: true };

      if (Capacitor.isNativePlatform()) {
        // Offline (e.g. Firebase unreachable without a VPN), a plain RTDB
        // update never reaches the server and never touches the device
        // cache — the cached profile keeps `hasSeenWelcomeTour: false` and
        // the tour reappears on every profile re-emission / app restart.
        // Persist locally and queue the write for the next sync instead.
        if (!this.networkService.isOnline$.value) {
          await this.userDataService.updateOfflineProfile(user.uid, changes);
          return;
        }
        // Online: still update the cache first so a later drop to offline
        // doesn't fall back to the stale value before the listener re-caches.
        await this.userDataService.updateCachedProfile(user.uid, changes).catch(() => {});
      }

      await this.userDataService.updateUserProfile(user.uid, changes);
    } catch (error) {
      console.error('Failed to record welcome tour completion:', error);
    }
  }
}
