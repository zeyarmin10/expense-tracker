import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, of } from 'rxjs';
import { Capacitor } from '@capacitor/core';
import { TranslateModule } from '@ngx-translate/core';

import { WelcomeTourComponent } from './welcome-tour.component';
import { AuthService } from '../../../services/auth';
import { UserDataService } from '../../../services/user-data';
import { NetworkService } from '../../../services/network.service';

describe('WelcomeTourComponent finish()', () => {
  let userData: jasmine.SpyObj<UserDataService>;
  let isOnline$: BehaviorSubject<boolean>;
  let component: WelcomeTourComponent;
  let emitted: boolean[];

  function setup(native: boolean, online: boolean): void {
    spyOn(Capacitor, 'isNativePlatform').and.returnValue(native);
    isOnline$ = new BehaviorSubject<boolean>(online);
    userData = jasmine.createSpyObj<UserDataService>('UserDataService', [
      'updateOfflineProfile',
      'updateCachedProfile',
      'updateUserProfile',
    ]);
    userData.updateOfflineProfile.and.resolveTo({} as any);
    userData.updateCachedProfile.and.resolveTo({} as any);
    userData.updateUserProfile.and.resolveTo();

    TestBed.configureTestingModule({
      imports: [WelcomeTourComponent, TranslateModule.forRoot()],
      providers: [
        { provide: AuthService, useValue: { currentUser$: of({ uid: 'u1' }) } },
        { provide: UserDataService, useValue: userData },
        { provide: NetworkService, useValue: { isOnline$ } },
      ],
    });
    component = TestBed.createComponent(WelcomeTourComponent).componentInstance;
    emitted = [];
    component.closed.subscribe(value => emitted.push(value));
  }

  async function finish(): Promise<void> {
    await (component as any).finish();
  }

  it('native + offline: saves locally and queues the write, skipping the RTDB update', async () => {
    setup(true, false);
    await finish();
    expect(emitted).toEqual([true]);
    expect(userData.updateOfflineProfile).toHaveBeenCalledOnceWith('u1', { hasSeenWelcomeTour: true });
    expect(userData.updateUserProfile).not.toHaveBeenCalled();
  });

  it('native + online: updates the device cache and the server', async () => {
    setup(true, true);
    await finish();
    expect(emitted).toEqual([true]);
    expect(userData.updateCachedProfile).toHaveBeenCalledOnceWith('u1', { hasSeenWelcomeTour: true });
    expect(userData.updateUserProfile).toHaveBeenCalledOnceWith('u1', { hasSeenWelcomeTour: true });
    expect(userData.updateOfflineProfile).not.toHaveBeenCalled();
  });

  it('native + online: a missing cache does not block the server write', async () => {
    setup(true, true);
    userData.updateCachedProfile.and.rejectWith(new Error('no cache'));
    await finish();
    expect(userData.updateUserProfile).toHaveBeenCalledOnceWith('u1', { hasSeenWelcomeTour: true });
  });

  it('web: writes straight to the server only', async () => {
    setup(false, false);
    await finish();
    expect(userData.updateUserProfile).toHaveBeenCalledOnceWith('u1', { hasSeenWelcomeTour: true });
    expect(userData.updateCachedProfile).not.toHaveBeenCalled();
    expect(userData.updateOfflineProfile).not.toHaveBeenCalled();
  });

  it('only finishes once even if tapped repeatedly', async () => {
    setup(true, false);
    await Promise.all([finish(), finish()]);
    expect(emitted).toEqual([true]);
    expect(userData.updateOfflineProfile).toHaveBeenCalledTimes(1);
  });
});
