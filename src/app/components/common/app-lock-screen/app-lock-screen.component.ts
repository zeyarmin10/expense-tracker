import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { LockKeyhole, LucideAngularModule } from 'lucide-angular';
import { AppLockService } from '../../../services/app-lock.service';
import { AuthService } from '../../../services/auth';

/**
 * Covers the whole app while the app lock is up. The system biometric prompt
 * opens on its own; this screen is what stays behind it if the user cancels,
 * with a way to try again or to log out (which also turns the lock off).
 */
@Component({
  selector: 'app-lock-screen',
  standalone: true,
  imports: [TranslateModule, LucideAngularModule],
  templateUrl: './app-lock-screen.component.html',
  styleUrls: ['./app-lock-screen.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AppLockScreenComponent {
  private appLock = inject(AppLockService);
  private authService = inject(AuthService);
  private router = inject(Router);

  readonly iconLock = LockKeyhole;

  unlock(): void {
    void this.appLock.unlock();
  }

  async logout(): Promise<void> {
    await this.authService.logout(true);
    void this.router.navigate(['/login']);
  }
}
