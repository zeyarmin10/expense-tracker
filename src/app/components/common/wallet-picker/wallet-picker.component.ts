import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { walletTone } from '../../../utils/tones';
import { AsyncPipe, NgFor, NgIf } from '@angular/common';
import { TranslateModule } from '@ngx-translate/core';
import { Banknote, Landmark, LucideAngularModule, LucideIconData, Smartphone, Wallet as WalletIcon } from 'lucide-angular';
import { BehaviorSubject, combineLatest } from 'rxjs';
import { map } from 'rxjs/operators';
import { DEFAULT_WALLET_ID, Wallet, WalletService, WalletType } from '../../../services/wallet.service';

export const WALLET_TYPE_ICONS: Record<WalletType, LucideIconData> = {
  cash: Banknote,
  mobile: Smartphone,
  bank: Landmark,
  other: WalletIcon,
};

/**
 * Wallet chips for the personal Expense / Income forms. Renders nothing
 * until the user has a second wallet, so people who only track cash never
 * see an extra field.
 */
@Component({
  selector: 'app-wallet-picker',
  standalone: true,
  imports: [NgIf, NgFor, AsyncPipe, TranslateModule, LucideAngularModule],
  templateUrl: './wallet-picker.component.html',
  styleUrls: ['./wallet-picker.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WalletPickerComponent {
  readonly walletTone = walletTone;
  private walletService = inject(WalletService);

  private readonly walletId$ = new BehaviorSubject<string>(DEFAULT_WALLET_ID);
  private readonly allowArchived$ = new BehaviorSubject<boolean>(false);

  @Input() set walletId(id: string | null | undefined) {
    this.walletId$.next(id || DEFAULT_WALLET_ID);
  }
  get walletId(): string {
    return this.walletId$.value;
  }

  /** On an edit: keep offering the wallet the record already uses, even if it was archived since. */
  @Input() set allowArchived(value: boolean) {
    this.allowArchived$.next(!!value);
  }

  @Output() walletIdChange = new EventEmitter<string>();

  readonly wallets$ = combineLatest([this.walletService.wallets$, this.walletId$, this.allowArchived$]).pipe(
    map(([wallets, selected, allowArchived]) => {
      const list = wallets.filter(w => !w.archived || (allowArchived && w.id === selected));
      // The remembered "last used" wallet may since have been archived or
      // deleted: fall back to Cash instead of saving to a wallet that isn't
      // offered. Runs even while the chips are hidden (only one wallet).
      if (wallets.length && !list.some(w => w.id === selected)) {
        queueMicrotask(() => {
          if (this.walletId$.value !== selected) return;
          this.walletId$.next(DEFAULT_WALLET_ID);
          this.walletIdChange.emit(DEFAULT_WALLET_ID);
        });
      }
      return list;
    }),
  );

  readonly icons = WALLET_TYPE_ICONS;

  isSelected(wallet: Wallet): boolean {
    return this.walletId === wallet.id;
  }

  select(wallet: Wallet): void {
    if (this.isSelected(wallet)) return;
    this.walletId$.next(wallet.id);
    this.walletIdChange.emit(wallet.id);
  }

  trackById(_: number, wallet: Wallet): string {
    return wallet.id;
  }
}
