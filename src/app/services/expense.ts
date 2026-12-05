import { Injectable, inject } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import {
  Database,
  ref,
  onValue,
  push,
  update,
  DatabaseReference,
  query,
  orderByChild,
  equalTo,
  get,
  objectVal,
  child,
} from '@angular/fire/database';
import { Observable, Subject, from, of, firstValueFrom, combineLatest } from 'rxjs';
import { map, switchMap, catchError, filter } from 'rxjs/operators';
import { DataIExpense as IExpense, ExpenseLineItem } from '../core/models/data';
import { AuthService } from './auth';
import { UAParser } from 'ua-parser-js';
import { getActiveGroupId, UserDataService, UserProfile, PublicUserProfile } from './user-data';
import { SpaceContextService } from './space-context.service';
import { SpaceDataService } from './space-data.service';
import { SpaceSwitchLoadingService } from './space-switch-loading.service';
import { toLocalDateKey } from './date-filter.service';
import { PersonalOfflineDataService } from './personal-offline-data.service';
import { SharedOfflineDataService } from './shared-offline-data.service';
import { NetworkService } from './network.service';
import { GuardedWriteService } from './guarded-write.service';

import { changedFields, hasRealChanges } from '../utils/changed-fields';
/** Fields whose change is reported as "X changed …" (same as editHistory). */
const EXPENSE_TRACKED_FIELDS = ['itemName', 'price', 'quantity', 'unit', 'category', 'date', 'productId'] as const;

export type ServiceIExpense = IExpense & {
  id: string;
  unit?: string;
  totalCost: number;
  updatedByName?: string;
  updatedByPhotoURL?: string | null;
  createdByName?: string; // Add createdByName to the service model
  createdByPhotoURL?: string | null;
  userDisplayName?: string;
  userPhotoURL?: string | null;
};

export type { ExpenseLineItem };

// Every product-purchase consumer (stock/profit math, a multi-item Recorded
// Purchases row) should read through this instead of `expense.productId`/
// `quantity`/`price` directly — mirrors getIncomeLineItems() in income.ts.
export function getExpenseLineItems(expense: ServiceIExpense): ExpenseLineItem[] {
  if (expense.lineItems && expense.lineItems.length > 0) {
    return expense.lineItems;
  }
  if (expense.productId) {
    const quantity = Number(expense.quantity) || 0;
    const price = Number(expense.price) || 0;
    // totalCost is the one field a single-item purchase has always
    // reliably had — prefer it over quantity*price, matching the same
    // reasoning as getIncomeLineItems()'s amount fallback.
    const subtotal = Number(expense.totalCost) || quantity * price;
    return [{
      productId: expense.productId,
      productName: '',
      quantity,
      price,
      subtotal,
    }];
  }
  return [];
}

@Injectable({
  providedIn: 'root',
})
export class ExpenseService {
  private db: Database = inject(Database);
  private authService: AuthService = inject(AuthService);
  private userDataService: UserDataService = inject(UserDataService);
  private spaceContextService: SpaceContextService = inject(SpaceContextService);
  private spaceDataService: SpaceDataService = inject(SpaceDataService);
  private spaceSwitchLoadingService = inject(SpaceSwitchLoadingService);
  private personalOfflineData = inject(PersonalOfflineDataService);
  private sharedOfflineData = inject(SharedOfflineDataService);
  private network = inject(NetworkService);
  private guardedWrite = inject(GuardedWriteService);

  constructor() {}

  private getExpensesRef(userId: string): DatabaseReference {
    return ref(this.db, `users/${userId}/expenses`);
  }

  private getGroupExpensesRef(groupId: string): DatabaseReference {
    return ref(this.db, `group_data/${groupId}/expenses`);
  }

  private getExpenseRef(userId: string, expenseId: string): DatabaseReference {
    return ref(this.db, `users/${userId}/expenses/${expenseId}`);
  }

  private getGroupExpenseRef(groupId: string, expenseId: string): DatabaseReference {
    return ref(this.db, `group_data/${groupId}/expenses/${expenseId}`);
  }

  private async refreshConnectionStateForWrite(): Promise<void> {
    if (this.network.isOnline$.value) {
      await this.network.refreshInternetAccess();
    }
  }

  // Reads the public display-identity mirror (name + photo only) rather
  // than the full profile — this is all a "created by" join ever needs,
  // and unlike the full profile it's readable regardless of shared-space
  // state, so it can't be broken by space-switching or permission gaps.
  private async safeGetUserProfile(uid: string): Promise<PublicUserProfile | null> {
    try {
      return await firstValueFrom(this.userDataService.getPublicProfile(uid));
    } catch {
      return null;
    }
  }

  private getProfilePhotoURL(profile: { photoURL?: string | null } | null | undefined): string | null {
    if (!profile) {
      return null;
    }

    const profileWithImages = profile as {
      photoURL?: string | null;
      avatarUrl?: string | null;
      imageUrl?: string | null;
      profileImageUrl?: string | null;
      picture?: string | null;
    };

    return (
      profileWithImages.photoURL ||
      profileWithImages.avatarUrl ||
      profileWithImages.imageUrl ||
      profileWithImages.profileImageUrl ||
      profileWithImages.picture ||
      null
    );
  }

  getExpenses(
    startDate?: Date,
    endDate?: Date,
    profileOverride?: UserProfile,
    // Optional, per-call side-channel: emits true right before a failed
    // fetch falls back to an empty array below, false right before a
    // successful one returns — lets a caller that cares (expense-overview)
    // tell "fetch failed" apart from "genuinely zero expenses" without
    // changing this method's return type/behavior for the other callers
    // (dashboard, profit, cash-flow, budget, expense) that don't pass one.
    loadErrorSignal?: Subject<boolean>,
  ): Observable<ServiceIExpense[]> {
    const profile$ = profileOverride
      ? of(profileOverride)
      : this.authService.userProfile$.pipe(
          filter((profile): profile is UserProfile => profile !== null),
        );

    return combineLatest([profile$, this.network.isOnline$]).pipe(
      switchMap(([profile]) => {
        if (this.sharedOfflineData.isOfflineShared(profile)) {
          return from(this.sharedOfflineData.read<IExpense>(profile, 'expenses')).pipe(
            map(records => {
              const start = startDate ? toLocalDateKey(startDate) : null;
              const end = endDate ? toLocalDateKey(endDate) : null;
              return Object.entries(records).map(([id, expense]) => ({
                id, ...expense,
                totalCost: expense.lineItems?.length
                  ? (expense.totalCost ?? expense.lineItems.reduce((sum, item) => sum + item.subtotal, 0))
                  : (expense.quantity ?? 0) * (expense.price ?? 0),
                createdByName: expense.createdByName || 'Former Member',
                createdByPhotoURL: expense.createdByPhotoURL || null,
              } as ServiceIExpense)).filter(expense => expense.status !== 'void' &&
                (!start || !end || (expense.date >= start && expense.date <= end)));
            }),
          );
        }
        if (this.personalOfflineData.isOfflinePersonal(profile)) {
          return from(this.personalOfflineData.read<IExpense>(profile, 'expenses')).pipe(
            map(expensesData => {
              const start = startDate ? toLocalDateKey(startDate) : null;
              const end = endDate ? toLocalDateKey(endDate) : null;
              const expenses = Object.entries(expensesData).map(([id, expense]) => ({
                id,
                ...expense,
                totalCost: expense.lineItems?.length
                  ? (expense.totalCost ?? expense.lineItems.reduce((sum, item) => sum + item.subtotal, 0))
                  : (expense.quantity ?? 0) * (expense.price ?? 0),
                createdByName: expense.createdByName || profile.displayName || 'Former Member',
                createdByPhotoURL: expense.createdByPhotoURL || profile.photoURL || null,
                userDisplayName: expense.createdByName || profile.displayName || 'Former Member',
                userPhotoURL: expense.createdByPhotoURL || profile.photoURL || null,
              } as ServiceIExpense));
              loadErrorSignal?.next(false);
              return expenses.filter(expense =>
                expense.status !== 'void' &&
                (!start || !end || (expense.date >= start && expense.date <= end)),
              );
            }),
          );
        }
        return this.spaceSwitchLoadingService.track(
          from(this.spaceDataService.getActiveCollectionContext(profile, 'expenses')),
        ).pipe(
          switchMap(({ canonicalRef, legacyRef }) => {
            const baseRef = canonicalRef || legacyRef;
            // Keep the complete collection in the offline cache.
            const expenses$ = objectVal<Record<string, Record<string, unknown>> | null>(baseRef).pipe(
          switchMap(async (expensesData) => {
            const offlineData = getActiveGroupId(profile) ? this.sharedOfflineData : this.personalOfflineData;
            const serverRecords = expensesData || {};
            await offlineData.cacheRemote(profile, 'expenses', serverRecords);
            const records = Capacitor.isNativePlatform()
              ? await offlineData.read<IExpense>(profile, 'expenses')
              : serverRecords;

            const userIds = new Set<string>();
            Object.values(records).forEach((expense: any) => {
              if (expense.userId) userIds.add(expense.userId);
              if (expense.updatedBy) userIds.add(expense.updatedBy);
            });

            const userProfilePromises = [...userIds].map(userId =>
              this.safeGetUserProfile(userId).then(profile => ({ userId, profile }))
            );

            const userProfilesArray = await Promise.all(userProfilePromises);
            const userProfiles = userProfilesArray.reduce((acc, { userId, profile }) => {
              if (profile) {
                acc[userId] = profile;
              }
              return acc;
            }, {} as { [userId: string]: PublicUserProfile });

            const expenses = Object.keys(records).map((key) => {
              const expense = records[key] as unknown as IExpense;
              // Prefer the live profile (kept current by the member) over the
              // snapshot stored on the record at creation time — the snapshot
              // is only a fallback for members whose profile can no longer be
              // read (e.g. removed from the space).
              const creatorProfile = expense.userId ? userProfiles[expense.userId] : undefined;
              const createdByName = creatorProfile
                ? (creatorProfile.displayName || 'Former Member')
                : (expense.createdByName || 'Former Member');
              const createdByPhotoURL = creatorProfile
                ? this.getProfilePhotoURL(creatorProfile)
                : (expense.createdByPhotoURL || null);

              const updaterProfile = expense.updatedBy ? userProfiles[expense.updatedBy] : undefined;
              const updatedByName = expense.updatedBy ? (updaterProfile?.displayName ?? undefined) : undefined;
              const updatedByPhotoURL = expense.updatedBy
                ? (updaterProfile ? this.getProfilePhotoURL(updaterProfile) : (expense.updatedByPhotoURL || null))
                : null;

              return {
                id: key,
                ...expense,
                totalCost: expense.lineItems?.length
                  ? (expense.totalCost ?? expense.lineItems.reduce((sum, item) => sum + item.subtotal, 0))
                  : (expense.quantity ?? 0) * (expense.price ?? 0),
                createdByName,
                createdByPhotoURL,
                updatedByName: updatedByName,
                updatedByPhotoURL,
                userDisplayName: createdByName,
                userPhotoURL: createdByPhotoURL,
              } as ServiceIExpense;
            });

            loadErrorSignal?.next(false);
            // Voided (soft-deleted) records stay in Firebase forever for
            // audit purposes but never surface here — every caller (lists,
            // InventoryService's stock derivation, ProfitLossService's
            // totals, SalesReport) reads through this one method, so
            // filtering once here is enough to fix all of them at once.
            const start = startDate ? toLocalDateKey(startDate) : null;
            const end = endDate ? toLocalDateKey(endDate) : null;
            return expenses.filter((e) => e.status !== 'void' &&
              (!start || !end || (e.date >= start && e.date <= end)));
          }),
          catchError((error) => {
            console.error('Error fetching expenses:', error);
            loadErrorSignal?.next(true);
            return of([]);
          })
            );
            return this.spaceSwitchLoadingService.track(expenses$);
          }),
        );
      }),
    );
  }

  async addExpense(
    expenseData: Omit<
      IExpense,
      'id' | 'userId' | 'groupId' | 'totalCost' | 'device' | 'editedDevice' | 'updatedAt' | 'updatedBy' | 'currency' | 'createdByName'
    >,
    /**
     * Personal space only: create the record under this fixed id, and only if
     * nothing is there yet (recurring entries, so no device creates one twice).
     */
    options: { recordId?: string } = {},
  ): Promise<void> {
    const profile = await firstValueFrom(this.authService.userProfile$);
    if (!profile?.uid) {
      throw new Error('User not authenticated.');
    }
    await this.refreshConnectionStateForWrite();
    const currentUser = await firstValueFrom(this.authService.currentUser$);

    const parser = new UAParser();
    const result = parser.getResult();
    const device = `${result.browser.name} on ${result.os.name}, Model: ${result.device.model || 'Unknown'} (${result.device.vendor || 'Unknown'})`;

    if (this.sharedOfflineData.isOfflineShared(profile)) {
      const id = this.sharedOfflineData.createRecordId('expenses');
      const totalCost = expenseData.lineItems?.length
        ? expenseData.lineItems.reduce((sum, item) => sum + item.subtotal, 0)
        : (expenseData.quantity ?? 0) * (expenseData.price ?? 0);
      await this.sharedOfflineData.write(profile, 'expenses', 'set', id, {
        ...expenseData, userId: profile.uid, groupId: getActiveGroupId(profile),
        createdByName: profile.displayName || 'Anonymous',
        createdByPhotoURL: this.getProfilePhotoURL(profile) || currentUser?.photoURL || null,
        currency: profile.currency, totalCost, createdAt: new Date().toISOString(), device,
      });
      return;
    }

    if (this.personalOfflineData.isOfflinePersonal(profile)) {
      const id = options.recordId || this.personalOfflineData.createRecordId('expenses');
      if (options.recordId && (await this.personalOfflineData.read(profile, 'expenses'))[id]) return;
      const totalCost = expenseData.lineItems?.length
        ? expenseData.lineItems.reduce((sum, item) => sum + item.subtotal, 0)
        : (expenseData.quantity ?? 0) * (expenseData.price ?? 0);
      await this.personalOfflineData.write(profile, 'expenses', options.recordId ? 'setIfMissing' : 'set', id, {
        ...expenseData,
        userId: profile.uid,
        createdByName: profile.displayName || 'Anonymous',
        createdByPhotoURL: this.getProfilePhotoURL(profile) || currentUser?.photoURL || null,
        currency: profile.currency,
        totalCost,
        createdAt: new Date().toISOString(),
        device,
      });
      return;
    }

    const totalCost = expenseData.lineItems?.length
      ? expenseData.lineItems.reduce((sum, item) => sum + item.subtotal, 0)
      : (expenseData.quantity ?? 0) * (expenseData.price ?? 0);
    let currency: string;
    let expensesRef: DatabaseReference;

    const activeGroupId = getActiveGroupId(profile);
    const { canonicalRef, legacyRef } = await this.spaceDataService.getActiveCollectionContext(profile, 'expenses');

    if (activeGroupId) {
      const space = await firstValueFrom(this.spaceContextService.getSpace(activeGroupId));
      currency = space?.currency || profile.currency;
      expensesRef = canonicalRef || legacyRef;
    } else {
      currency = profile.currency;
      expensesRef = canonicalRef || legacyRef;
    }

    const newExpense: Omit<IExpense, 'id' | 'updatedAt' | 'editedDevice' | 'updatedBy'> = {
      ...expenseData,
      userId: profile.uid,
      createdByName: profile.displayName || 'Anonymous',
      createdByPhotoURL: this.getProfilePhotoURL(profile) || currentUser?.photoURL || null,
      currency: currency,
      totalCost,
      createdAt: new Date().toISOString(),
      device: device,
    };

    if (activeGroupId) {
      (newExpense as any).groupId = activeGroupId;
    }

    if (options.recordId && !activeGroupId) {
      await this.guardedWrite.setIfMissing(child(expensesRef, options.recordId), newExpense as unknown as Record<string, unknown>);
      return;
    }
    await this.guardedWrite.push(expensesRef, newExpense);
  }

  async updateExpense(
    expenseId: string,
    updates: Partial<Omit<IExpense, 'id' | 'userId' | 'groupId' | 'totalCost'>>
  ): Promise<'saved' | 'unchanged'> {
    const profile = await firstValueFrom(this.authService.userProfile$);
    if (!profile?.uid) {
      throw new Error('User not authenticated.');
    }
    await this.refreshConnectionStateForWrite();

    const currentUser = await firstValueFrom(this.authService.currentUser$);

    const parser = new UAParser();
    const result = parser.getResult();
    const editedDevice = `${result.browser.name} on ${result.os.name}, Model: ${result.device.model || 'Unknown'} (${result.device.vendor || 'Unknown'})`;

    if (this.personalOfflineData.isOfflinePersonal(profile)) {
      const cached = await this.personalOfflineData.read<IExpense>(profile, 'expenses');
      const currentExpense = cached[expenseId];
      if (!currentExpense) throw new Error('Expense not found on this device.');
      // Saved without changing anything: not an edit.
      if (!hasRealChanges(currentExpense as unknown as Record<string, unknown>, updates as Record<string, unknown>)) return 'unchanged';
      const quantity = updates.quantity ?? currentExpense.quantity;
      const price = updates.price ?? currentExpense.price;
      const now = new Date().toISOString();
      await this.personalOfflineData.write(profile, 'expenses', 'update', expenseId, {
        ...updates,
        updatedAt: now,
        editedDevice,
        updatedBy: profile.uid,
        updatedByPhotoURL: this.getProfilePhotoURL(profile) || currentUser?.photoURL || null,
        updatedFields: changedFields(currentExpense as unknown as Record<string, unknown>, updates as Record<string, unknown>, EXPENSE_TRACKED_FIELDS),
        totalCost: (quantity ?? 0) * (price ?? 0),
      });
      return 'saved';
    }

    if (this.sharedOfflineData.isOfflineShared(profile)) {
      const cached = await this.sharedOfflineData.read<IExpense>(profile, 'expenses');
      const currentExpense = cached[expenseId];
      if (!currentExpense) throw new Error('Expense not found on this device.');
      // Saved without changing anything: not an edit.
      if (!hasRealChanges(currentExpense as unknown as Record<string, unknown>, updates as Record<string, unknown>)) return 'unchanged';
      const quantity = updates.quantity ?? currentExpense.quantity;
      const price = updates.price ?? currentExpense.price;
      await this.sharedOfflineData.write(profile, 'expenses', 'update', expenseId, {
        ...updates,
        updatedAt: new Date().toISOString(),
        editedDevice,
        updatedBy: profile.uid,
        updatedByPhotoURL: this.getProfilePhotoURL(profile) || currentUser?.photoURL || null,
        updatedFields: changedFields(currentExpense as unknown as Record<string, unknown>, updates as Record<string, unknown>, EXPENSE_TRACKED_FIELDS),
        totalCost: (quantity ?? 0) * (price ?? 0),
      }, currentExpense.updatedAt || currentExpense.createdAt || null);
      return 'saved';
    }

    const activeGroupId = getActiveGroupId(profile);
    const currentSpaceId = this.spaceDataService.getCurrentSpaceId(profile);
    const { canonicalRef, spaceId } = await this.spaceDataService.getActiveCollectionContext(profile, 'expenses');
    const expenseRef = canonicalRef && currentSpaceId
      ? ref(this.db, `space_data/${currentSpaceId}/expenses/${expenseId}`)
      : activeGroupId
        ? this.getGroupExpenseRef(activeGroupId, expenseId)
        : this.getExpenseRef(profile.uid, expenseId);

    // ── ပြောင်းလဲမှုမတိုင်မှီ current data ယူပြီး diff စစ်မည် ──
    const currentExpense = await this.getExpense(expenseId);
    // Saved without changing anything: not an edit (no write, no history).
    if (!hasRealChanges(currentExpense as unknown as Record<string, unknown>, updates as Record<string, unknown>)) return 'unchanged';

    // ── Changed fields ကို detect ──
    const TRACKED_FIELDS = EXPENSE_TRACKED_FIELDS;
    const changes: Record<string, { from: any; to: any }> = {};
    const sanitize = (val: any) => (val === undefined || val === null) ? '' : val;
    for (const field of TRACKED_FIELDS) {
      const oldVal = (currentExpense as any)[field];
      const newVal = (updates as any)[field];
      // Same rule as changedFields(): '' vs undefined/null isn't a change.
      if (changedFields({ [field]: oldVal }, { [field]: newVal }, [field]).length) {
        changes[field] = {
          from: sanitize(oldVal),
          to: sanitize(newVal)
        };
      }
    }

    const now = new Date().toISOString();

    // ── totalCost recalculate ──
    const quantity = updates.quantity ?? currentExpense.quantity;
    const price    = updates.price    ?? currentExpense.price;

    const updatedData: any = {
      ...updates,
      updatedAt: now,
      editedDevice: editedDevice,
      updatedBy: profile.uid,
      updatedByPhotoURL: this.getProfilePhotoURL(profile) || currentUser?.photoURL || null,
      // Same diff as editHistory below, kept on the record for the avatar tooltip.
      updatedFields: Object.keys(changes),
      totalCost: (quantity ?? 0) * (price ?? 0),
    };

    // ── Step 1: main fields update ──
    await this.guardedWrite.update(expenseRef, updatedData);

    // ── Step 2: editHistory ကို push() နဲ့ သပ်သပ်ထည့် ──
    // Firebase update() မှာ nested path (editHistory/key) မသုံးနိုင်
    // push() သုံးမှသာ auto-key နဲ့ array-like node ဖြစ်မယ်
    if (Object.keys(changes).length > 0) {
      const historyRef = canonicalRef && spaceId
        ? ref(this.db, `space_data/${spaceId}/expenses/${expenseId}/editHistory`)
        : ref(
            this.db,
            activeGroupId
              ? `group_data/${activeGroupId}/expenses/${expenseId}/editHistory`
              : `users/${profile.uid}/expenses/${expenseId}/editHistory`
          );
      await this.guardedWrite.push(historyRef, {
        editedAt: now,
        editedBy: profile.uid,
        editedByName: profile.displayName || 'Unknown',
        editedByPhotoURL: this.getProfilePhotoURL(profile) || currentUser?.photoURL || null,
        device: editedDevice,
        changes,
      });
    }
    return 'saved';
  }

  async deleteExpense(expenseId: string): Promise<void> {
    const profile = await firstValueFrom(this.authService.userProfile$);
    if (!profile?.uid) {
      throw new Error('User not authenticated.');
    }
    await this.refreshConnectionStateForWrite();
    if (this.personalOfflineData.isOfflinePersonal(profile)) {
      await this.personalOfflineData.write(profile, 'expenses', 'remove', expenseId);
      return;
    }
    if (this.sharedOfflineData.isOfflineShared(profile)) {
      const current = await this.sharedOfflineData.read<IExpense>(profile, 'expenses');
      await this.sharedOfflineData.write(profile, 'expenses', 'remove', expenseId, undefined,
        current[expenseId]?.updatedAt || current[expenseId]?.createdAt || null);
      return;
    }
    const activeGroupId = getActiveGroupId(profile);
    const currentSpaceId = this.spaceDataService.getCurrentSpaceId(profile);
    const { canonicalRef } = await this.spaceDataService.getActiveCollectionContext(profile, 'expenses');
    const expenseRef = canonicalRef && currentSpaceId
      ? ref(this.db, `space_data/${currentSpaceId}/expenses/${expenseId}`)
      : activeGroupId
        ? this.getGroupExpenseRef(activeGroupId, expenseId)
        : this.getExpenseRef(profile.uid, expenseId);
    await this.guardedWrite.remove(expenseRef);
  }

  // The user-facing "Delete" action for a purchase — cancels it instead of
  // erasing it. Excluded from getExpenses() (status !== 'void') so stock
  // and totals correct themselves automatically; the row itself is kept
  // forever for audit purposes. See deleteExpense() above for the (now
  // UI-unused) true hard-delete.
  async voidExpense(expenseId: string, reason?: string): Promise<void> {
    const profile = await firstValueFrom(this.authService.userProfile$);
    if (!profile?.uid) {
      throw new Error('User not authenticated.');
    }
    await this.refreshConnectionStateForWrite();
    const currentUser = await firstValueFrom(this.authService.currentUser$);

    if (this.personalOfflineData.isOfflinePersonal(profile)) {
      const now = new Date().toISOString();
      await this.personalOfflineData.write(profile, 'expenses', 'update', expenseId, {
        status: 'void', voidedAt: now, voidedBy: profile.uid,
        voidedByName: profile.displayName || 'Unknown', voidReason: reason || null,
      });
      return;
    }
    if (this.sharedOfflineData.isOfflineShared(profile)) {
      const current = await this.sharedOfflineData.read<IExpense>(profile, 'expenses');
      await this.sharedOfflineData.write(profile, 'expenses', 'update', expenseId, {
        status: 'void', voidedAt: new Date().toISOString(), voidedBy: profile.uid,
        voidedByName: profile.displayName || 'Unknown', voidReason: reason || null,
      }, current[expenseId]?.updatedAt || current[expenseId]?.createdAt || null);
      return;
    }

    const activeGroupId = getActiveGroupId(profile);
    const currentSpaceId = this.spaceDataService.getCurrentSpaceId(profile);
    const { canonicalRef } = await this.spaceDataService.getActiveCollectionContext(profile, 'expenses');
    const expenseRef = canonicalRef && currentSpaceId
      ? ref(this.db, `space_data/${currentSpaceId}/expenses/${expenseId}`)
      : activeGroupId
        ? this.getGroupExpenseRef(activeGroupId, expenseId)
        : this.getExpenseRef(profile.uid, expenseId);

    const now = new Date().toISOString();
    await this.guardedWrite.update(expenseRef, {
      status: 'void',
      voidedAt: now,
      voidedBy: profile.uid,
      voidedByName: profile.displayName || 'Unknown',
      voidReason: reason || null,
    });

    const historyRef = canonicalRef && currentSpaceId
      ? ref(this.db, `space_data/${currentSpaceId}/expenses/${expenseId}/editHistory`)
      : ref(
          this.db,
          activeGroupId
            ? `group_data/${activeGroupId}/expenses/${expenseId}/editHistory`
            : `users/${profile.uid}/expenses/${expenseId}/editHistory`
        );
    await this.guardedWrite.push(historyRef, {
      editedAt: now,
      editedBy: profile.uid,
      editedByName: profile.displayName || 'Unknown',
      editedByPhotoURL: this.getProfilePhotoURL(profile) || currentUser?.photoURL || null,
      changes: { status: { from: 'active', to: 'void' } },
    });
  }

  getExpense(expenseId: string): Promise<ServiceIExpense> {
    return firstValueFrom(
      this.authService.userProfile$.pipe(
        switchMap((profile) => {
          if (!profile) {
            throw new Error('User not authenticated.');
          }
          if (this.personalOfflineData.isOfflinePersonal(profile)) {
            return from(this.personalOfflineData.read<IExpense>(profile, 'expenses')).pipe(
              map(expenses => {
                const expense = expenses[expenseId];
                if (!expense) throw new Error('Expense not found.');
                return {
                  id: expenseId,
                  ...expense,
                  totalCost: expense.lineItems?.length
                    ? (expense.totalCost ?? expense.lineItems.reduce((sum, item) => sum + item.subtotal, 0))
                    : (expense.quantity ?? 0) * (expense.price ?? 0),
                } as ServiceIExpense;
              }),
            );
          }
          return from(this.spaceDataService.getActiveCollectionContext(profile, 'expenses')).pipe(
            switchMap(({ canonicalRef }) => {
              const activeGroupId = getActiveGroupId(profile);
              const currentSpaceId = this.spaceDataService.getCurrentSpaceId(profile);
              const expenseRef = canonicalRef && currentSpaceId
                ? ref(this.db, `space_data/${currentSpaceId}/expenses/${expenseId}`)
                : activeGroupId
                  ? this.getGroupExpenseRef(activeGroupId, expenseId)
                  : this.getExpenseRef(profile.uid, expenseId);

              return new Promise<ServiceIExpense>((resolve, reject) => {
                onValue(
                  expenseRef,
              async (snapshot) => {
                if (snapshot.exists()) {
                  const expense = snapshot.val() as IExpense;
                  let updatedByName: string | undefined = undefined;
                  let updatedByPhotoURL = expense.updatedByPhotoURL || null;
                  let createdByName: string | undefined = expense.createdByName;
                  let createdByPhotoURL = expense.createdByPhotoURL || null;

                  if (expense.updatedBy) {
                    const userProfile = await this.safeGetUserProfile(expense.updatedBy);
                    updatedByName = userProfile?.displayName || 'Unknown User';
                    updatedByPhotoURL = userProfile ? this.getProfilePhotoURL(userProfile) : updatedByPhotoURL;
                  }

                  // Always re-fetch the live profile rather than trusting the
                  // stored snapshot — otherwise a member's name/photo update
                  // never reaches records they created before the update.
                  if (expense.userId) {
                    const userProfile = await this.safeGetUserProfile(expense.userId);
                    if (userProfile) {
                      createdByName = userProfile.displayName ?? createdByName;
                      createdByPhotoURL = this.getProfilePhotoURL(userProfile);
                    }
                  }

                  resolve({
                    id: snapshot.key!,
                    ...expense,
                    totalCost: expense.lineItems?.length
                      ? (expense.totalCost ?? expense.lineItems.reduce((sum, item) => sum + item.subtotal, 0))
                      : (expense.quantity ?? 0) * (expense.price ?? 0),
                    createdByName: createdByName || 'Former Member',
                    createdByPhotoURL,
                    updatedByName: updatedByName,
                    updatedByPhotoURL,
                    userDisplayName: createdByName || 'Former Member',
                    userPhotoURL: createdByPhotoURL,
                  } as ServiceIExpense);
                } else {
                  reject('Expense not found.');
                }
              },
              (error) => reject(error)
                );
              });
            }),
          );
        })
      )
    );
  }

  async isCategoryInUse(categoryName: string): Promise<boolean> {
    const profile = await firstValueFrom(this.authService.userProfile$);
    if (!profile) {
      return false;
    }

    const { canonicalRef, legacyRef } = await this.spaceDataService.getActiveCollectionContext(profile, 'expenses');
    const expensesRef = canonicalRef || legacyRef;

    const categoryQuery = query(
      expensesRef,
      orderByChild('category'),
      equalTo(categoryName)
    );

    try {
      const snapshot = await get(categoryQuery);
      return snapshot.exists();
    } catch (error) {
      console.error('Error checking category usage:', error);
      return false;
    }
  }
}
