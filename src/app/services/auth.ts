import { Injectable, inject, Injector } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import {
  Auth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
  User,
  onAuthStateChanged,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithCredential,
  AuthErrorCodes,
  getAdditionalUserInfo,
  getRedirectResult,
  deleteUser,
  reauthenticateWithPopup,
  reauthenticateWithCredential,
  EmailAuthProvider,
  sendPasswordResetEmail,
  updatePassword,
} from '@angular/fire/auth';
import { AngularFireDatabase } from '@angular/fire/compat/database';
import { TranslateService } from '@ngx-translate/core';
import { Observable, Subject, of, from, firstValueFrom, shareReplay, combineLatest } from 'rxjs';
import { switchMap, map } from 'rxjs/operators';
import { UserDataService, UserProfile } from './user-data';
import { DataManagerService } from './data-manager';
import { SessionManagementService } from './session-management';
import { SpaceContextService } from './space-context.service';
import { NetworkService } from './network.service';
import Swal from 'sweetalert2';
import { GoogleAuth } from '@codetrix-studio/capacitor-google-auth';

/** A sign-in failure whose `message` is already translated for the user.
 * `silent` marks failures the user caused on purpose (closing the Google
 * account picker), which should not show an error at all. */
export class AuthError extends Error {
  constructor(message: string, readonly code: string, readonly silent = false) {
    super(message);
    this.name = 'AuthError';
  }
}

// Google Play Services sign-in status codes, as rejected by the native
// GoogleAuth plugin (PluginCall.reject(message, "" + statusCode)).
const GOOGLE_STATUS_CODE_MAP: Record<string, string> = {
  '7': 'auth/network-request-failed', // NETWORK_ERROR
  '8': 'google/internal-error', // INTERNAL_ERROR
  '10': 'google/developer-error', // DEVELOPER_ERROR (SHA-1 / client id mismatch)
  '15': 'auth/timeout', // TIMEOUT
  '16': 'auth/cancelled-by-user', // CANCELED
  '12500': 'google/sign-in-failed', // SIGN_IN_FAILED
  '12501': 'auth/cancelled-by-user', // SIGN_IN_CANCELLED
  '12502': 'auth/cancelled-popup-request', // SIGN_IN_CURRENTLY_IN_PROGRESS
};

const SILENT_AUTH_CODES = new Set([
  'auth/cancelled-by-user',
  'auth/popup-closed-by-user',
  'auth/cancelled-popup-request',
  'auth/user-cancelled',
]);

const NETWORK_AUTH_CODES = new Set([
  'auth/network-request-failed',
  'auth/timeout',
]);

@Injectable({
  providedIn: 'root',
})
export class AuthService {
  private auth: Auth = inject(Auth);
  private isGoogleAuthInitialized = false;
  private db: AngularFireDatabase = inject(AngularFireDatabase);

  public get currentUserId(): string | null {
    return this.auth.currentUser ? this.auth.currentUser.uid : null;
  }

  currentUser$: Observable<User | null>;
  userProfile$: Observable<UserProfile | null>;

  private _logoutSuccess = new Subject<boolean>();
  logoutSuccess$: Observable<boolean> = this._logoutSuccess.asObservable();

  private newUserRegisteredSource = new Subject<string>();
  newUserRegistered$ = this.newUserRegisteredSource.asObservable();

  translateService = inject(TranslateService);
  private networkService = inject(NetworkService);

  constructor(private injector: Injector) {
    this.currentUser$ = new Observable<User | null>((observer) => {
      return onAuthStateChanged(this.auth, (user) => {
        observer.next(user);
      }, (error) => observer.error(error));
    }).pipe(shareReplay({ bufferSize: 1, refCount: true }));

    this.userProfile$ = this.currentUser$.pipe(
      switchMap((user) => {
        if (!user) {
          return of(null);
        }
        const userDataService = this.injector.get(UserDataService);
        const spaceContextService = this.injector.get(SpaceContextService);

        return userDataService.getUserProfile(user.uid).pipe(
          switchMap((profile) => combineLatest([of(profile), this.networkService.isOnline$])),
          switchMap(([profile, online]) => {
            if (!profile) {
              return of(null);
            }
            // Self-healing backfill: keep this account's public directory
            // entry (display name + photo, readable by any signed-in user)
            // in sync, so older accounts get one automatically on login.
            userDataService.mirrorPublicProfile(user.uid, profile.displayName, profile.photoURL);
            const activeSpaceId = profile.currentSpaceId || profile.groupId || profile.personalSpaceId || null;

            if (!activeSpaceId) {
              return of({
                ...profile,
                accountType: profile.accountType || 'personal',
                groupId: profile.groupId || null,
              } as UserProfile);
            }

            // The profile is persisted locally for Phase 1. Avoid waiting on
            // the space listener when the device is offline; otherwise a
            // valid cached personal profile never reaches the app shell.
            if (!online) {
              return of(profile);
            }

            return spaceContextService.getSpace(activeSpaceId).pipe(
              switchMap((space) => {
                if (!space) {
                  return of(profile);
                }

                if (space.type === 'group') {
                  return of({
                    ...profile,
                    currentSpaceId: activeSpaceId,
                    currentSpaceType: 'group',
                    currentSpaceName: space.name,
                    currentSpaceRole:
                      profile.spaceMemberships?.[activeSpaceId] ||
                      'member',
                    accountType: 'group',
                    groupId: activeSpaceId,
                    currency: space.currency || profile.currency,
                    budgetPeriod: (space.budgetPeriod ||
                      null) as UserProfile['budgetPeriod'],
                    budgetStartDate: space.budgetStartDate || null,
                    budgetEndDate: space.budgetEndDate || null,
                    selectedBudgetPeriodId:
                      space.selectedBudgetPeriodId || null,
                  } as UserProfile);
                }

                return of({
                  ...profile,
                  currentSpaceId: activeSpaceId,
                  currentSpaceType: 'personal',
                  currentSpaceName: space.name,
                  currentSpaceRole:
                    profile.spaceMemberships?.[activeSpaceId] || 'owner',
                  accountType: 'personal',
                  groupId: null,
                } as UserProfile);
              }),
            );
          }),
        );
      }),
      shareReplay({ bufferSize: 1, refCount: true }),
    );
  }

  async register(email: string, password: string, name?: string): Promise<User> {
    try {
      await this.assertHasConnection();
      const userCredential = await createUserWithEmailAndPassword(
        this.auth,
        email,
        password,
      );
      if (name) {
        await updateProfile(userCredential.user, { displayName: name });
      }
      this.newUserRegisteredSource.next(userCredential.user.uid);
      await this.handleInvite(userCredential.user);
      return userCredential.user;
    } catch (error: any) {
      // The caller (login page) shows the modal — showing one here too
      // stacked two error dialogs for a single failure.
      throw await this.toAuthError(error);
    }
  }

  async login(email: string, password: string): Promise<User> {
    try {
      await this.assertHasConnection();
      const userCredential = await signInWithEmailAndPassword(
        this.auth,
        email,
        password,
      );
      await this.handleInvite(userCredential.user);
      this.setLoginTime();
      return userCredential.user;
    } catch (error: any) {
      throw await this.toAuthError(error);
    }
  }

  async sendPasswordReset(email: string): Promise<void> {
    try {
      await this.assertHasConnection();
      await sendPasswordResetEmail(this.auth, email);
    } catch (error: any) {
      throw await this.toAuthError(error);
    }
  }

  // updatePassword() requires a recent sign-in — re-authenticate with the
  // current password first, same pattern deleteAccount() uses for
  // password-provider accounts.
  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    const currentUser = this.auth.currentUser;
    if (!currentUser?.email) throw new Error('No authenticated user');

    try {
      const credential = EmailAuthProvider.credential(currentUser.email, currentPassword);
      await reauthenticateWithCredential(currentUser, credential);
      await updatePassword(currentUser, newPassword);
    } catch (error: any) {
      throw await this.toAuthError(error);
    }
  }

  // ✅ initialize() ကို တစ်ကြိမ်တည်းသာ ခေါ်ပါ — ထပ်ခေါ်ရင် crash ဖြစ်တယ်
  private async ensureGoogleAuthInitialized(): Promise<void> {
    if (this.isGoogleAuthInitialized) return;
    await GoogleAuth.initialize({
      clientId:
        '114245767214-70122qvh2g7qor3cc4udhghkk4h2s179.apps.googleusercontent.com',
      scopes: ['profile', 'email'],
      grantOfflineAccess: true,
    });
    this.isGoogleAuthInitialized = true;
  }

  // ✅ Native GoogleAuth plugin ကို login page ရောက်တာနဲ့ warm up လုပ်ထားရန် —
  // sign-in ခလုတ်ကို ပထမဆုံးအကြိမ်နှိပ်တဲ့အခါ initialize() ရဲ့ bridge/Play-Services
  // ကြန့်ကြာမှုကို ခံစားစရာမလိုအောင် ကြိုတင်ခေါ်ထားသည်
  async preloadGoogleAuth(): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;
    try {
      await this.ensureGoogleAuthInitialized();
    } catch (e) {
      console.warn('Google Auth preload failed:', e);
    }
  }

  async signInWithGoogle(): Promise<User> {
    try {
      // Fail fast offline — otherwise the native account picker opens and
      // only errors after the user has already picked an account.
      await this.assertHasConnection();
      if (Capacitor.isNativePlatform()) {
        // ── Android Native Google Sign-In ──
        await this.ensureGoogleAuthInitialized();

        // Note: previously called GoogleAuth.signOut() here before every
        // sign-in to force the account chooser to appear. That added a
        // native+network round trip to every single login attempt, not just
        // account switches, and was a major contributor to perceived
        // slowness. signIn() on Android shows its own account picker, so
        // this is being removed — verify on-device that account selection
        // still works as expected after this change.
        const googleUser = await GoogleAuth.signIn();
        const idToken = googleUser.authentication.idToken;

        if (!idToken) {
          throw new Error('Google Sign-In failed: No ID token');
        }

        const credential = GoogleAuthProvider.credential(idToken);
        // The Google account picker has already resolved by this point, so
        // whatever's left is a pure network call to Firebase — safe to
        // bound with a timeout without risking cutting off a slow user
        // still choosing an account. Some ISPs (e.g. in Myanmar, without a
        // VPN) throttle/block Google auth endpoints, which otherwise left
        // this hanging forever with no error and no way back to the login
        // form.
        const userCredential = await this.withTimeout(
          signInWithCredential(this.auth, credential),
          15000,
        );

        const additionalUserInfo = getAdditionalUserInfo(userCredential);
        if (additionalUserInfo?.isNewUser) {
          this.newUserRegisteredSource.next(userCredential.user.uid);
        }

        this.setLoginTime();
        await this.handleInvite(userCredential.user);
        return userCredential.user;
      } else {
        // ── Web Popup — account chooser အမြဲပေါ်အောင် ──
        const provider = new GoogleAuthProvider();
        // ✅ prompt: 'select_account' ထည့်ရင် account chooser အမြဲပေါ်တယ်
        provider.setCustomParameters({ prompt: 'select_account' });
        const userCredential = await signInWithPopup(this.auth, provider);

        const additionalUserInfo = getAdditionalUserInfo(userCredential);
        if (additionalUserInfo?.isNewUser) {
          this.newUserRegisteredSource.next(userCredential.user.uid);
        }

        this.setLoginTime();
        await this.handleInvite(userCredential.user);
        return userCredential.user;
      }
    } catch (error: any) {
      console.error('Google sign-in error:', error);
      throw await this.toAuthError(error);
    }
  }

  /** Throws a clear "no internet" error before contacting Google/Firebase
   * when the device has no network at all. */
  private async assertHasConnection(): Promise<void> {
    if (!(await this.networkService.hasPhysicalConnection())) {
      throw new AuthError(this.translateService.instant('AUTH_NO_INTERNET'), 'auth/no-internet');
    }
  }

  /** Maps any sign-in failure (Firebase JS SDK, native Google plugin, our
   * own timeout) to one AuthError with a single, specific translated message. */
  private async toAuthError(error: any): Promise<AuthError> {
    if (error instanceof AuthError) return error;

    const code = this.normalizeAuthErrorCode(error);
    if (SILENT_AUTH_CODES.has(code)) {
      return new AuthError('', code, true);
    }
    if (NETWORK_AUTH_CODES.has(code)) {
      // Same failure, two different fixes: turn on data vs. use a VPN.
      const hasConnection = await this.networkService.hasPhysicalConnection();
      return new AuthError(
        this.translateService.instant(hasConnection ? 'AUTH_SERVER_UNREACHABLE' : 'AUTH_NO_INTERNET'),
        code,
      );
    }
    return new AuthError(this.getFirebaseErrorMessage({ code, message: error?.message }), code);
  }

  private normalizeAuthErrorCode(error: any): string {
    const raw = error?.code != null ? String(error.code) : '';
    if (raw.startsWith('auth/')) return raw;
    if (GOOGLE_STATUS_CODE_MAP[raw]) return GOOGLE_STATUS_CODE_MAP[raw];

    const message = String(error?.message || '').toLowerCase();
    if (message.includes('canceled') || message.includes('cancelled')) return 'auth/cancelled-by-user';
    if (message.includes('network')) return 'auth/network-request-failed';
    return raw ? `google/${raw}` : 'unknown';
  }

  private withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(Object.assign(new Error('Sign-in timed out'), { code: 'auth/timeout' }));
      }, ms);
      promise.then(
        (value) => { clearTimeout(timer); resolve(value); },
        (error) => { clearTimeout(timer); reject(error); },
      );
    });
  }

  private setLoginTime() {
    const sessionManagementService = this.injector.get(
      SessionManagementService,
    );
    const now = new Date().getTime();
    localStorage.setItem('loginTime', now.toString());
    sessionManagementService.startSessionMonitoring();
  }

  private async handleInvite(user: User): Promise<void> {
    const urlParams = new URLSearchParams(window.location.search);
    const inviteCode = urlParams.get('invite_code');

    if (inviteCode && this.networkService.isOnline$.value) {
      const inviteRef = this.db.object(`invitations/${inviteCode}`);
      const inviteSnap = await inviteRef.query.get();

      if (inviteSnap.exists()) {
        const inviteData = inviteSnap.val();
        if (inviteData.status === 'pending') {
          const userDataService = this.injector.get(UserDataService);
          const spaceContextService = this.injector.get(SpaceContextService);
          const role = 'member';
          const existingProfile = await firstValueFrom(
            userDataService.getUserProfile(user.uid),
          );
          // inviteCode is stored on the membership record so security rules
          // can verify the join against a matching pending invitation.
          await this.db
            .object(`space_members/${inviteData.groupId}/${user.uid}`)
            .set({ role: role, inviteCode });

          const space = await firstValueFrom(spaceContextService.getSpace(inviteData.groupId));

          const nextProfile: Partial<UserProfile> = {
            accountType: 'group',
            currentSpaceId: inviteData.groupId,
            currentSpaceType: 'group',
            currentSpaceName: space?.name || 'Group',
            currentSpaceRole: role,
            spaceMemberships: {
              ...(existingProfile?.spaceMemberships || {}),
              [inviteData.groupId]: role,
            },
          };

          await userDataService.updateUserProfile(user.uid, {
            ...nextProfile,
          });

          try {
            await inviteRef.update({
              status: 'accepted',
              acceptedBy: user.uid,
              acceptedAt: new Date().toISOString(),
            });
          } catch (error) {
            console.warn(
              'Invitation status could not be updated, but the user has been successfully added to the group. This may be due to database security rules, and this warning can likely be ignored.',
              error,
            );
          }
        }
      }
    }
  }

  async logout(isManualLogout: boolean = false): Promise<void> {
    const sessionManagementService = this.injector.get(
      SessionManagementService,
    );
    try {
      // ✅ Native မှာ Google session ပါ clear လုပ်ပါ
      // ဒါမှ နောက်တကြိမ် Sign in with Google နှိပ်ရင် account chooser ပြမယ်
      if (Capacitor.isNativePlatform()) {
        // ✅ initialize ဖြစ်ပြီးမှသာ GoogleAuth.signOut() ခေါ်ပါ
        if (this.isGoogleAuthInitialized) {
          try {
            await GoogleAuth.signOut();
          } catch (e) {
            console.warn('GoogleAuth signOut error:', e);
          }
        }
      }

      await signOut(this.auth);
      localStorage.removeItem('loginTime');
      localStorage.removeItem('lastActivityTime');
      sessionManagementService.stopSessionMonitoring();
      this._logoutSuccess.next(isManualLogout);
    } catch (error: any) {
      console.error('Logout failed in AuthService:', error);
      throw new Error(this.getFirebaseErrorMessage(error.code));
    }
  }

  async deleteAccount(password?: string): Promise<void> {
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw new Error('No authenticated user');

    const uid = currentUser.uid;
    const userDataService = this.injector.get(UserDataService);
    const dataManagerService = this.injector.get(DataManagerService);

    const profile = await firstValueFrom(userDataService.getUserProfile(uid));
    if (!profile) throw new Error('User profile not found');

    const personalSpaceId = profile.personalSpaceId;
    const allMemberships = { ...(profile.spaceMemberships || {}) };
    const groupIds = Object.keys(allMemberships).filter(id => id !== personalSpaceId);

    // Block deletion if user owns a group that still has other members
    for (const groupId of groupIds) {
      const role = allMemberships[groupId];
      if (role === 'owner' || role === 'admin') {
        const memberSnap = await this.db.database.ref(`space_members/${groupId}`).get();
        if (memberSnap.exists()) {
          const otherMembers = Object.keys(memberSnap.val() || {}).filter(id => id !== uid);
          if (otherMembers.length > 0) {
            const spaceSnap = await this.db.database.ref(`spaces/${groupId}/name`).get();
            const groupName = spaceSnap.exists() ? spaceSnap.val() : '';
            throw new Error(`HAS_MEMBERS:${groupName}`);
          }
        }
      }
    }

    // Re-authenticate before any deletion
    const providerId = currentUser.providerData[0]?.providerId;

    if (providerId === 'google.com') {
      if (Capacitor.isNativePlatform()) {
        await this.ensureGoogleAuthInitialized();
        try { await GoogleAuth.signOut(); } catch {}
        const googleUser = await GoogleAuth.signIn();
        const credential = GoogleAuthProvider.credential(googleUser.authentication.idToken);
        await reauthenticateWithCredential(currentUser, credential);
      } else {
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        await reauthenticateWithPopup(currentUser, provider);
      }
    } else if (providerId === 'password') {
      if (!password) throw new Error('Password required for re-authentication');
      const credential = EmailAuthProvider.credential(currentUser.email!, password);
      await reauthenticateWithCredential(currentUser, credential);
    }

    // Remove from all groups / delete owned groups
    for (const groupId of groupIds) {
      const role = allMemberships[groupId];
      if (role === 'owner' || role === 'admin') {
        // Auto-revoke pending invitations so deleteGroup won't block
        const inviteSnap = await this.db.database.ref('invitations')
          .orderByChild('groupId').equalTo(groupId).get();
        if (inviteSnap.exists()) {
          const invitations = inviteSnap.val() as Record<string, any>;
          await Promise.all(
            Object.entries(invitations)
              .filter(([, inv]) => (inv as any)?.status === 'pending')
              .map(([inviteId]) => this.db.database.ref(`invitations/${inviteId}`).remove()),
          );
        }
        await dataManagerService.deleteGroup(groupId, uid);
      } else {
        await dataManagerService.removeGroupMember(groupId, uid);
      }
    }

    // Clean up personal space data. Re-read personalSpaceId instead of using
    // the value captured at the top of this method: deleteGroup() above can
    // lazily materialize a real personal space as a side effect (via
    // SpaceContextService.ensurePersonalSpace) for an account that didn't
    // have one yet, and using the stale value here would leave that
    // freshly-created space orphaned in the database.
    //
    // A personal space can also still be "virtual" (see
    // SpaceContextService.buildVirtualPersonalSpaceId) — referenced from the
    // user's profile but never actually materialized under spaces/
    // space_members/group_data. Security rules only allow removing a space
    // to its own members, so check membership first instead of always
    // attempting the remove and tripping permission_denied for those accounts.
    const finalProfile = await userDataService.fetchUserProfile(uid);
    const finalPersonalSpaceId = finalProfile?.personalSpaceId || personalSpaceId;
    if (finalPersonalSpaceId) {
      try {
        const memberSnap = await this.db.database
          .ref(`space_members/${finalPersonalSpaceId}/${uid}`)
          .get();
        if (memberSnap.exists()) {
          // Their write rules are gated on this membership entry still
          // existing, and each .remove() here is validated independently
          // (not one atomic transaction) — so remove space_members last,
          // once everything that depends on it is already gone, instead of
          // racing it in parallel and risking an intermittent denial.
          await Promise.all([
            // Legacy group-style storage (rarely populated for a personal
            // space, but harmless to clear) plus the canonical space_data
            // path that SpaceDataService migrates real expense/income/
            // budget/category/voucher data into once the space is used.
            this.db.database.ref(`group_data/${finalPersonalSpaceId}`).remove(),
            this.db.database.ref(`space_data/${finalPersonalSpaceId}`).remove(),
            this.db.database.ref(`spaces/${finalPersonalSpaceId}`).remove(),
          ]);
          await this.db.database.ref(`space_members/${finalPersonalSpaceId}`).remove();
        }
      } catch (error) {
        console.warn('Personal space cleanup skipped:', error);
      }
    }

    // Push tokens and reminder settings live outside users/{uid}. Left behind,
    // the daily-reminder cron keeps sending to a deleted account, and the
    // streak copy (lastEntryDate, streakDays) outlives the account. Best
    // effort: the account deletion goes ahead even if this fails.
    await Promise.all([
      this.db.database.ref(`notification_tokens/${uid}`).remove(),
      this.db.database.ref(`notification_settings/${uid}`).remove(),
    ]).catch(error => console.warn('Notification cleanup skipped:', error));

    // Delete user profile node
    await userDataService.deleteUserData(uid);

    // Delete Firebase Auth account
    await deleteUser(currentUser);

    localStorage.removeItem('loginTime');
    localStorage.removeItem('lastActivityTime');
    this._logoutSuccess.next(true);
  }

  public getFirebaseErrorMessage(error: any): string {
    // Already translated by toAuthError — don't wrap it a second time.
    if (error instanceof AuthError) return error.message;
    if (error && typeof error.code === 'string') {
      switch (error.code) {
        case AuthErrorCodes.EMAIL_EXISTS:
          return this.translateService.instant('AUTH_EMAIL_EXISTS_ERROR');
        case 'auth/invalid-email':
          return this.translateService.instant('INVALID_EMAIL');
        case 'auth/operation-not-allowed':
          return this.translateService.instant('OPERATION_NOT_ALLOWED');
        case 'auth/weak-password':
          return this.translateService.instant('WEAK_PASSWORD');
        case 'auth/user-disabled':
          return this.translateService.instant('USER_DISABLED');
        case 'auth/user-not-found':
          return this.translateService.instant('USER_NOT_FOUND');
        case 'auth/wrong-password':
          return this.translateService.instant('WRONG_PASSWORD');
        case 'auth/popup-closed-by-user':
          return this.translateService.instant('POPUP_CLOSED_BY_USER');
        case 'auth/cancelled-popup-request':
          return this.translateService.instant('CANCELLED_POPUP_REQUEST');
        case 'auth/network-request-failed':
          return this.translateService.instant('NETWORK_REQUEST_FAILED');
        case 'auth/invalid-credential':
        case 'auth/invalid-login-credentials':
          return this.translateService.instant('INVALID_CREDENTIAL');
        case 'auth/no-internet':
          return this.translateService.instant('AUTH_NO_INTERNET');
        case 'auth/account-exists-with-different-credential':
          return this.translateService.instant('AUTH_ACCOUNT_EXISTS_DIFFERENT_METHOD');
        case 'auth/popup-blocked':
          return this.translateService.instant('AUTH_POPUP_BLOCKED');
        case 'google/sign-in-failed':
          return this.translateService.instant('GOOGLE_SIGN_IN_FAILED');
        case 'google/developer-error':
          return this.translateService.instant('GOOGLE_SIGN_IN_CONFIG_ERROR', { code: error.code });
        case 'google/internal-error':
          return this.translateService.instant('GOOGLE_SIGN_IN_INTERNAL_ERROR');
        case 'auth/timeout':
          return this.translateService.instant('SIGN_IN_TIMEOUT');
        case 'auth/too-many-requests':
          return this.translateService.instant('TOO_MANY_REQUESTS');
        case 'auth/missing-email':
          return this.translateService.instant('INVALID_EMAIL');
        default:
          return this.translateService.instant('GENERIC', { code: error.code });
      }
    } else if (error && typeof error.message === 'string') {
      return this.translateService.instant('AUTH_GENERIC_MESSAGE_ERROR', {
        message: error.message,
      });
    } else {
      return this.translateService.instant('AUTH_UNEXPECTED_ERROR');
    }
  }
}
