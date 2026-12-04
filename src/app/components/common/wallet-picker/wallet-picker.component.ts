import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { AsyncPipe, NgFor, NgIf } from '@angular/common';
import { TranslateModule } from '@ngx-translate/core';
import { Banknote, Landmark, LucideAngularModule, LucideIconData, Smartphone, Wallet as WalletIcon } from 'lucide-angular';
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
  private walletService = inject(WalletService);

  @Input() walletId: string | null | undefined = DEFAULT_WALLET_ID;
  @Output() walletIdChange = new EventEmitter<string>();

  // Keep showing a wallet the record already uses, even if it was archived since.
  readonly wallets$ = this.walletService.wallets$.pipe(
    map(wallets => wallets.filter(w => !w.archived || w.id === this.walletId)),
  );

  readonly icons = WALLET_TYPE_ICONS;

  isSelected(wallet: Wallet): boolean {
    return (this.walletId || DEFAULT_WALLET_ID) === wallet.id;
  }

  select(wallet: Wallet): void {
    if (this.isSelected(wallet)) return;
    this.walletId = wallet.id;
    this.walletIdChange.emit(wallet.id);
  }

  trackById(_: number, wallet: Wallet): string {
    return wallet.id;
  }
}
