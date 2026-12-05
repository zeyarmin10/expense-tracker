import { Injectable, inject } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import {
  Database,
  get,
  limitToFirst,
  objectVal,
  push,
  query,
  ref,
  set,
  update,
} from '@angular/fire/database';
import { Auth } from '@angular/fire/auth';
import { Observable, combineLatest, map, of, switchMap, catchError, from, tap } from 'rxjs';
import { CategoryService } from './category';
import { Space, SpaceRole, UserSpaceSummary } from './space.model';
import { UserDataService, UserProfile, getActiveGroupId } from './user-data';
import { OfflineStoreService } from './offline-store.service';
import { NetworkService } from './network.service';
import { GroupOfflineAccessService } from './group-offline-access.service';

@Injectable({
  providedIn: 'root',
})
export class SpaceContextService {
  private db = inject(Database);
  private firebaseAuth = inject(Auth);
  private userDataService = inject(UserDataService);
  private categoryService = inject(CategoryService);
  private offlineStore = inject(OfflineStoreService);
  private network = inject(NetworkService);
  private groupOfflineAccess = inject(GroupOfflineAccessService);
  private readonly virtualPersonalPrefix = 'personal:';

  private isVirtualPersonalSpaceId(spaceId: string | null | undefined): boolean {
    return !!spaceId && spaceId.startsWith(this.virtualPersonalPrefix);
  }

  private buildVirtualPersonalSpaceId(userId: string): string {
    return `${this.virtualPersonalPrefix}${userId}`;
  }

  private isPermissionDenied(error: any): boolean {
    // The SDK reports denials in several shapes: listener cancellations
    // carry code 'PERMISSION_DENIED' / message 'permission_denied at ...',
    // while a one-shot get() throws a plain Error('Permission denied') with
    // no code at all — match all of them.
    return (
      String(error?.code || '').toUpperCase() === 'PERMISSION_DENIED' ||
      /^permission[ _]denied/i.test(String(error?.message || ''))
    );
  }

  // Accounts whose space predates the /space_members backfill (or that hit
  // the permission-denied fallback in ensurePersonalSpace) never got a
  // /space_members/{spaceId}/{uid} entry written, even though their own
  // profile (spaceMemberships / personalSpaceId) claims access. Since the
  // deployed database rules authorize /spaces and /space_data reads off of
  // /space_members, that mismatch shows up as "permission denied" when
  // switching back into a space the user legitimately owns. Self-heal by
  // writing the missing entry (best-effort) before the read that depends on it.
  private async ensureOwnSpaceMembership(
    userId: string,
    spaceId: string,
    role: SpaceRole,
  ): Promise<void> {
    try {
      const memberSnapshot = await get(ref(this.db, `space_members/${spaceId}/${userId}`));
      if (!memberSnapshot.exists()) {
        await update(ref(this.db), {
          [`/space_members/${spaceId}/${userId}`]: { role },
        });
      }
    } catch (error: any) {
      if (!this.isPermissionDenied(error)) {
        throw error;
      }
      console.warn(
        `[SpaceContextService] Could not self-heal space_members/${spaceId}/${userId} — ` +
        `the current database rules don't allow this account to backfill its own membership record.`,
      );
    }
  }

  /**
   * The mini inventory feature is group-space only, and opt-in per group
   * (see Space.inventoryEnabled) — a personal space (no active group) is
   * never enabled. Shared by the nav gating (app.ts), the Inventory page's
   * own redirect guard, and the Expense/Income forms' product-picker gating.
   */
  isInventoryEnabled$(profile: UserProfile | null): Observable<boolean> {
    const activeGroupId = getActiveGroupId(profile);
    if (!activeGroupId) {
      return of(false);
    }
    return this.getSpace(activeGroupId).pipe(map((space) => !!space?.inventoryEnabled));
  }

  getSpace(spaceId: string | null | undefined): Observable<Space | null> {
    if (!spaceId) {
      return of(null);
    }

    // Space names/settings are cached with the account's space list. This is
    // what lets the shop/dashboard resolve the selected space after an
    // offline switch without opening a Firebase listener.
    if (Capacitor.isNativePlatform() && !this.network.isOnline$.value) {
      const userId = this.firebaseAuth.currentUser?.uid;
      if (!userId) return of(null);
      return from(this.offlineStore.getCollection<UserSpaceSummary>(userId, 'spaces')).pipe(
        map(spaces => (spaces[spaceId] || null) as Space | null),
      );
    }

    if (this.isVirtualPersonalSpaceId(spaceId)) {
      const userId = spaceId.replace(this.virtualPersonalPrefix, '');
      return this.userDataService.getUserProfile(userId).pipe(
        map((profile) =>
          profile
            ? {
                id: spaceId,
                type: 'personal',
                name: profile.currentSpaceName || 'My Personal',
                ownerId: userId,
                currency: profile.currency || 'MMK',
                budgetPeriod: profile.budgetPeriod || null,
                budgetStartDate: profile.budgetStartDate || null,
                budgetEndDate: profile.budgetEndDate || null,
                selectedBudgetPeriodId: profile.selectedBudgetPeriodId || null,
                imageUrl: (profile as any).spaceImageUrl || (profile as any).photoURL || null,
                createdAt: profile.createdAt || Date.now(),
              }
            : null,
        ),
      );
    }

    const spaceRef = ref(this.db, `spaces/${spaceId}`);
    const legacyGroupRef = ref(this.db, `groups/${spaceId}`);
    // The /groups read is denied for spaces that never had a legacy record
    // (anything created directly under /spaces has no /group_members entry,
    // which the /groups read rule requires). A denied legacy read must mean
    // "no legacy data", never an error — otherwise it kills the whole
    // stream it's embedded in (userProfile$ has no catchError, and
    // getUserSpaces would silently drop the space from the list).
    const legacyGroup$ = objectVal<any>(legacyGroupRef).pipe(
      catchError(() => of(null)),
    );

    return objectVal<Space | null>(spaceRef).pipe(
      switchMap((space) => {
        if (space) {
          // If imageUrl is already set, no extra read needed. Personal
          // spaces also never have a /groups counterpart to backfill from —
          // only pre-image-support GROUP spaces do — so skip the legacy
          // read entirely for anything that isn't a group (it would only
          // ever be denied, since personal spaces have no /group_members).
          if (space.imageUrl || space.type !== 'group') {
            return of({ ...space, id: spaceId });
          }
          // Backfill imageUrl from groups node for spaces that predate image support
          return legacyGroup$.pipe(
            map((group) => ({
              ...space,
              id: spaceId,
              imageUrl: group?.imageUrl || group?.avatarUrl || group?.logoUrl || group?.photoURL || null,
            })),
          );
        }

        return legacyGroup$.pipe(
          map((group) => {
            if (!group) {
              return null;
            }

            const legacySpace: Space = {
              id: spaceId,
              type: 'group',
              name: group.groupName,
              ownerId: group.ownerId,
              currency: group.currency,
              budgetPeriod: group.budgetPeriod || null,
              budgetStartDate: group.budgetStartDate || null,
              budgetEndDate: group.budgetEndDate || null,
              selectedBudgetPeriodId: group.selectedBudgetPeriodId || null,
              imageUrl: group.imageUrl || group.avatarUrl || group.logoUrl || group.photoURL || null,
              createdAt: group.createdAt || null,
            };

            return legacySpace;
          }),
        );
      }),
    );
  }

  getUserSpaces(userId: string): Observable<UserSpaceSummary[]> {
    return this.userDataService.getUserProfile(userId).pipe(
      switchMap((profile) => {
        if (Capacitor.isNativePlatform() && !this.network.isOnline$.value) {
          return from(this.offlineStore.getCollection<UserSpaceSummary>(userId, 'spaces')).pipe(
            map(spaces => Object.values(spaces)),
          );
        }
        const memberships = profile?.spaceMemberships || {};
        const personalSpaceId =
          profile?.personalSpaceId || (profile?.uid ? this.buildVirtualPersonalSpaceId(profile.uid) : null);
        const entries = Object.entries(memberships).filter(
          ([spaceId]) => spaceId !== personalSpaceId,
        );
        const personalSpace$: Observable<UserSpaceSummary | null> = personalSpaceId
          ? of({
              id: personalSpaceId,
              type: 'personal' as const,
              name: 'My Personal',
              ownerId: userId,
              currency: profile?.currency || 'MMK',
              budgetPeriod: profile?.budgetPeriod || null,
              budgetStartDate: profile?.budgetStartDate || null,
              budgetEndDate: profile?.budgetEndDate || null,
              selectedBudgetPeriodId: profile?.selectedBudgetPeriodId || null,
              imageUrl: (profile as any)?.spaceImageUrl || (profile as any)?.photoURL || null,
              createdAt: profile?.createdAt || Date.now(),
              role: 'owner' as const,
            })
          : of(null);

        if (entries.length === 0) {
          return personalSpace$.pipe(
            map((space) => (space ? [space] : [])),
            tap(spaces => void this.cacheUserSpaces(userId, spaces)),
          );
        }

        return combineLatest(
          [personalSpace$, ...entries.map(([spaceId, role]) =>
            this.getSpace(spaceId).pipe(
              map((space) =>
                space
                  ? {
                      ...space,
                      role,
                    }
                  : null,
              ),
              // A stale/orphaned membership entry (e.g. permission denied on a
              // space that no longer has valid member data) must not take down
              // the whole list — drop just that entry instead.
              catchError(() => of(null)),
            ),
          )],
        ).pipe(
          map((spaces) => {
            const filtered = spaces.filter(
              (space): space is UserSpaceSummary => !!space,
            );

            const deduped = new Map<string, UserSpaceSummary>();
            for (const space of filtered) {
              if (!deduped.has(space.id!)) {
                deduped.set(space.id!, space);
              }
            }

            return [...deduped.values()];
          }),
          tap(spaces => void this.cacheUserSpaces(userId, spaces)),
        );
      }),
    );
  }

  private async cacheUserSpaces(userId: string, spaces: UserSpaceSummary[]): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;
    const records = Object.fromEntries(
      spaces.filter(space => !!space.id).map(space => [space.id!, space]),
    ) as unknown as Record<string, Record<string, unknown>>;
    await this.offlineStore.replaceCollection(
      userId,
      'spaces',
      records,
    );
  }

  // Several callers can race here in one session (signup flow, login
  // self-heal, app-start self-heal) — without single-flighting, two
  // concurrent runs would each push a fresh /spaces record and the loser's
  // space would be orphaned.
  private readonly ensuringPersonalSpaces = new Map<string, Promise<string>>();

  ensurePersonalSpace(userId: string): Promise<string> {
    const inFlight = this.ensuringPersonalSpaces.get(userId);
    if (inFlight) {
      return inFlight;
    }

    const promise = this.doEnsurePersonalSpace(userId).finally(() => {
      this.ensuringPersonalSpaces.delete(userId);
    });
    this.ensuringPersonalSpaces.set(userId, promise);
    return promise;
  }

  private async doEnsurePersonalSpace(userId: string): Promise<string> {
    const profile = await this.userDataService.fetchUserProfile(userId);
    if (!profile) {
      throw new Error('User profile not found.');
    }

    if (profile.personalSpaceId) {
      await this.ensureOwnSpaceMembership(userId, profile.personalSpaceId, 'owner');
      // A virtual current-space id is just a placeholder for "my personal
      // space" — upgrade it to the real one now that it exists, so data
      // access moves off the legacy users/{uid} paths.
      if (!profile.currentSpaceId || this.isVirtualPersonalSpaceId(profile.currentSpaceId)) {
        await this.switchSpace(userId, profile.personalSpaceId);
      }
      return profile.personalSpaceId;
    }

    const virtualPersonalSpaceId = this.buildVirtualPersonalSpaceId(userId);
    const personalSpaceRef = push(ref(this.db, 'spaces'));
    const personalSpaceId = personalSpaceRef.key;

    if (!personalSpaceId) {
      throw new Error('Failed to create personal space.');
    }

    const personalSpace: Space = {
      type: 'personal',
      name: 'My Personal',
      ownerId: userId,
      currency: profile.currency || 'MMK',
      budgetPeriod: profile.budgetPeriod || null,
      budgetStartDate: profile.budgetStartDate || null,
      budgetEndDate: profile.budgetEndDate || null,
      selectedBudgetPeriodId: profile.selectedBudgetPeriodId || null,
      imageUrl: (profile as any).spaceImageUrl || (profile as any).photoURL || null,
      createdAt: Date.now(),
    };

    // Same virtual-id upgrade as in the early-return branch above: a
    // 'personal:{uid}' current space should become the real one we create.
    const preservedCurrentSpaceId = this.isVirtualPersonalSpaceId(profile.currentSpaceId)
      ? null
      : profile.currentSpaceId;

    const updates: Record<string, unknown> = {
      [`/space_members/${personalSpaceId}/${userId}`]: { role: 'owner' },
      [`/users/${userId}/personalSpaceId`]: personalSpaceId,
      [`/users/${userId}/currentSpaceId`]:
        preservedCurrentSpaceId || profile.groupId || personalSpaceId,
      [`/users/${userId}/currentSpaceType`]:
        profile.currentSpaceType || (profile.groupId ? 'group' : 'personal'),
      [`/users/${userId}/spaceMemberships/${personalSpaceId}`]: 'owner',
      [`/users/${userId}/accountType`]:
        profile.accountType || (profile.groupId ? 'group' : 'personal'),
      [`/users/${userId}/groupId`]: profile.groupId || null,
    };

    try {
      // The space record must exist before the owner membership write —
      // security rules verify spaces/$spaceId/ownerId === auth.uid for the
      // owner's self-membership, and a single multi-path update would be
      // evaluated against the pre-write state where the space doesn't exist.
      await set(personalSpaceRef, personalSpace);
      await update(ref(this.db), updates);
    } catch (error: any) {
      if (!this.isPermissionDenied(error)) {
        throw error;
      }

      await update(ref(this.db, `users/${userId}`), {
        personalSpaceId: virtualPersonalSpaceId,
        currentSpaceId:
          profile.currentSpaceId || profile.groupId || virtualPersonalSpaceId,
        currentSpaceType:
          profile.currentSpaceType || (profile.groupId ? 'group' : 'personal'),
        currentSpaceName:
          profile.currentSpaceName ||
          (profile.groupId ? undefined : 'My Personal'),
        currentSpaceRole:
          profile.currentSpaceRole ||
          (profile.groupId ? undefined : 'owner'),
        spaceMemberships: {
          ...(profile.spaceMemberships || {}),
          [virtualPersonalSpaceId]: 'owner',
        },
        accountType:
          profile.accountType || (profile.groupId ? 'group' : 'personal'),
        groupId: profile.groupId || null,
      });

      // No real space could be created, so users/{uid} is where this
      // account's data lives (the virtual space reads it): the starter
      // categories have to go there too.
      const personalCategoriesSnapshot = await get(ref(this.db, `users/${userId}/categories`));
      if (!personalCategoriesSnapshot.exists()) {
        const language = profile.language || 'my';
        await this.categoryService.addDefaultCategories(userId, language);
      }

      return virtualPersonalSpaceId;
    }

    await this.seedPersonalSpaceCategories(userId, personalSpaceId, profile.language || 'my');
    return personalSpaceId;
  }

  /**
   * Starter categories for a new personal space, written straight to
   * space_data (never users/{uid}, which is legacy storage). Skipped when
   * either place already has categories: an offline signup queues its seeds
   * to users/{uid}, and the backfill copies those into the space, so seeding
   * again here would leave every category twice.
   */
  private async seedPersonalSpaceCategories(userId: string, spaceId: string, language: string): Promise<void> {
    const canonicalRef = ref(this.db, `space_data/${spaceId}/categories`);
    const [canonical, legacy] = await Promise.all([
      get(query(canonicalRef, limitToFirst(1))),
      get(query(ref(this.db, `users/${userId}/categories`), limitToFirst(1))),
    ]);
    if (canonical.exists() || legacy.exists()) return;
    await this.categoryService.addDefaultCategories(userId, language, canonicalRef);
  }

  async switchSpace(userId: string, spaceId: string): Promise<void> {
    if (!Capacitor.isNativePlatform() && !this.network.isOnline$.value) {
      throw new Error('WEB_REQUIRES_INTERNET');
    }
    if (!this.network.isOnline$.value) {
      await this.switchSpaceOffline(userId, spaceId);
      return;
    }
    if (this.isVirtualPersonalSpaceId(spaceId)) {
      const ownVirtualId = this.buildVirtualPersonalSpaceId(userId);
      if (spaceId !== ownVirtualId) {
        throw new Error('Space access denied.');
      }
      await update(ref(this.db, `users/${userId}`), {
        currentSpaceId: spaceId,
        currentSpaceType: 'personal',
        currentSpaceName: 'My Personal',
        currentSpaceRole: 'owner',
        accountType: 'personal',
        groupId: null,
      });
      return;
    }

    const profile = await this.userDataService.fetchUserProfile(userId);
    const membershipRole = profile?.spaceMemberships?.[spaceId];
    const isOwnPersonalSpace = profile?.personalSpaceId === spaceId;
    if (!membershipRole && !isOwnPersonalSpace) {
      throw new Error('Space access denied.');
    }

    await this.ensureOwnSpaceMembership(
      userId,
      spaceId,
      isOwnPersonalSpace ? 'owner' : membershipRole!,
    );

    const spaceSnapshot = await get(ref(this.db, `spaces/${spaceId}`));

    // Only fall back to the legacy path when the canonical one truly has
    // nothing — personal spaces (and any space fully migrated to /spaces)
    // never have a /group_members entry, so this read would otherwise be
    // denied every time for them, even though it's never actually needed.
    // A denied legacy read means "no legacy data", not a failed switch.
    let legacyGroupSnapshot = null;
    if (!spaceSnapshot.exists()) {
      try {
        legacyGroupSnapshot = await get(ref(this.db, `groups/${spaceId}`));
      } catch (error: any) {
        if (!this.isPermissionDenied(error)) {
          throw error;
        }
      }
    }

    const space = (spaceSnapshot.exists()
      ? spaceSnapshot.val()
      : legacyGroupSnapshot?.exists()
        ? {
            ...legacyGroupSnapshot.val(),
            type: 'group',
          }
        : null) as Partial<Space> | null;

    if (!space) {
      if (profile?.personalSpaceId === spaceId) {
        await update(ref(this.db, `users/${userId}`), {
          currentSpaceId: spaceId,
          currentSpaceType: 'personal',
          currentSpaceName: 'My Personal',
          currentSpaceRole: 'owner',
          accountType: 'personal',
          groupId: null,
        });
        return;
      }
      throw new Error('Space not found.');
    }

    const isGroup = space.type === 'group';
    const role = isGroup
      ? profile?.spaceMemberships?.[spaceId] || 'member'
      : 'owner';

    await update(ref(this.db, `users/${userId}`), {
      currentSpaceId: spaceId,
      currentSpaceType: isGroup ? 'group' : 'personal',
      currentSpaceRole: role,
      accountType: isGroup ? 'group' : 'personal',
      groupId: isGroup ? spaceId : null,
    });
  }

  private async switchSpaceOffline(userId: string, spaceId: string): Promise<void> {
    const profile = await this.offlineStore.getProfile<UserProfile>(userId);
    if (!profile) throw new Error('Offline profile is not available on this device.');

    const cachedSpaces = await this.offlineStore.getCollection<UserSpaceSummary>(userId, 'spaces');
    const space = cachedSpaces[spaceId];
    const isOwnPersonalSpace =
      profile.personalSpaceId === spaceId ||
      spaceId === this.buildVirtualPersonalSpaceId(userId);
    const membershipRole = profile.spaceMemberships?.[spaceId];
    if ((!space && !isOwnPersonalSpace) || (!membershipRole && !isOwnPersonalSpace)) {
      throw new Error('Space access denied. Connect to the internet once to refresh your spaces.');
    }

    const isGroup = space?.type === 'group' || (!!membershipRole && !isOwnPersonalSpace);
    if (isGroup) {
      // Do this before changing the cached profile, so an expired group can
      // never be entered briefly and then locked by the app-shell overlay.
      await this.groupOfflineAccess.assertCanOpenOfflineGroup(spaceId);
    }
    const role = isGroup ? (membershipRole || space?.role || 'member') : 'owner';
    const contextUpdate: Partial<UserProfile> = {
      currentSpaceId: spaceId,
      currentSpaceType: isGroup ? 'group' : 'personal',
      currentSpaceName: space?.name || 'My Personal',
      currentSpaceRole: role,
      accountType: isGroup ? 'group' : 'personal',
      groupId: isGroup ? spaceId : null,
      // These fields are only a local runtime context. The queued server
      // patch below intentionally does not write group settings into the
      // user's personal profile.
      ...(space?.currency ? { currency: space.currency } : {}),
      ...(space ? {
        budgetPeriod: space.budgetPeriod || null,
        budgetStartDate: space.budgetStartDate || null,
        budgetEndDate: space.budgetEndDate || null,
        selectedBudgetPeriodId: space.selectedBudgetPeriodId || null,
      } : {}),
    };
    await this.userDataService.updateCachedProfile(userId, contextUpdate);
    await this.offlineStore.enqueue({
      id: this.offlineStore.createId('op'),
      kind: 'update',
      path: `users/${userId}`,
      payload: {
        currentSpaceId: contextUpdate.currentSpaceId,
        currentSpaceType: contextUpdate.currentSpaceType,
        currentSpaceName: contextUpdate.currentSpaceName,
        currentSpaceRole: contextUpdate.currentSpaceRole,
        accountType: contextUpdate.accountType,
        groupId: contextUpdate.groupId,
      },
      createdAt: this.offlineStore.nextOperationTimestamp(),
      attempts: 0,
    });
  }
}
