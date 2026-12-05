import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { walletTone } from '../../../utils/tones';
import { AsyncPipe, NgFor, NgIf } from '@angular/common';
import { TranslateModule } from '@ngx-translate/core';
import { Layers, LucideAngularModule } from 'lucide-angular';
import { BehaviorSubject, combineLatest } from 'rxjs';
import { map } from 'rxjs/operators';
import { Wallet, WalletService, resolveWalletId } from '../../../services/wallet.service';
import { WALLET_TYPE_ICONS } from '../wallet-picker/wallet-picker.component';

/** Keeps the records that count toward `walletId` ('' keeps everything). */
export function filterByWallet<T extends { walletId?: string | null }>(
  records: T[],
  walletId: string,
  wallets: Wallet[],
): T[] {
  // No wallets (a group space) or "All": nothing to filter.
  if (!walletId || !wallets.length) return records;
  const known = new Set(wallets.map(w => w.id));
  return records.filter(r => resolveWalletId(r.walletId, known) === walletId);
}

/**
 * "All wallets / Cash / KBZPay …" chips for list and report pages in the
 * personal space. Renders nothing until there is a second wallet, the same
 * rule as the wallet picker in the forms.
 */
@Component({
  selector: 'app-wallet-filter',
  standalone: true,
  imports: [NgIf, NgFor, AsyncPipe, TranslateModule, LucideAngularModule],
  templateUrl: './wallet-filter.component.html',
  styleUrls: ['../wallet-picker/wallet-picker.component.css', './wallet-filter.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WalletFilterComponent {
  readonly walletTone = walletTone;
  private walletService = inject(WalletService);
  private readonly selected$ = new BehaviorSubject<string>('');

  @Input() set selected(id: string | null | undefined) {
    this.selected$.next(id || '');
  }
  get selected(): string {
    return this.selected$.value;
  }

  @Output() selectedChange = new EventEmitter<string>();

  readonly icons = WALLET_TYPE_ICONS;
  readonly iconAll = Layers;

  // Archived wallets stay listed (after the active ones): their records are
  // still in past periods and should stay reachable from the filter.
  readonly wallets$ = combineLatest([this.walletService.wallets$, this.selected$]).pipe(
    map(([wallets, selected]) => {
      if (selected && wallets.length && !wallets.some(w => w.id === selected)) {
        // The filtered wallet was deleted: go back to "All".
        queueMicrotask(() => {
          if (this.selected$.value !== selected) return;
          this.choose('');
        });
      }
      return [...wallets.filter(w => !w.archived), ...wallets.filter(w => w.archived)];
    }),
  );

  choose(id: string): void {
    if (id === this.selected$.value) return;
    this.selected$.next(id);
    this.selectedChange.emit(id);
  }

  trackById(_: number, wallet: Wallet): string {
    return wallet.id;
  }
}
