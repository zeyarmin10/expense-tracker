import { Injectable, NgZone, inject } from '@angular/core';
import { Database, get, ref, remove, set, update } from '@angular/fire/database';
import { Auth, onAuthStateChanged } from '@angular/fire/auth';
import { BehaviorSubject, filter } from 'rxjs';
import { NetworkService } from './network.service';
import { OfflineOperation, OfflineStoreService } from './offline-store.service';
import { environment } from '../../environments/environment';
import { IncomeService } from './income';
import { WriteTimeoutError, withWriteTimeout } from './guarded-write.service';

/** Longest a replayed write may wait for the server before the queue pauses. */
const SYNC_OPERATION_TIMEOUT_MS = 20000;
/** Voucher replays upload images first, which can be slow on mobile data. */
const VOUCHER_UPLOAD_TIMEOUT_MS = 120000;

/** Replays durable local writes as soon as a connection returns. */
@Injectable({ providedIn: 'root' })
export class OfflineSyncService {
  private db = inject(Database);
  private auth = inject(Auth);
  private network = inject(NetworkService);
  private store = inject(OfflineStoreService);
  private incomeService = inject(IncomeService);
  private zone = inject(NgZone);
  private started = false;
  private syncing = false;
  private countRefreshVersion = 0;
  readonly pendingCount$ = new BehaviorSubject<number>(0);
  readonly conflictCount$ = new BehaviorSubject<number>(0);

  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;
    // Listen before the first IndexedDB read so a write during startup is
    // never missed until the next app launch.
    this.store.queueChanged$.subscribe(() => {
      void this.refreshPendingCount();
      if (this.network.isOnline$.value) void this.sync();
    });
    this.network.isOnline$.pipe(filter(Boolean)).subscribe(() => void this.sync());
    // Account switch: show only the new account's changes and replay them.
    onAuthStateChanged(this.auth, () => {
      void this.refreshPendingCount();
      if (this.network.isOnline$.value) void this.sync();
    });
    await this.refreshPendingCount();
    if (this.network.isOnline$.value) void this.sync();
  }

  async refreshPendingCount(): Promise<void> {
    const version = ++this.countRefreshVersion;
    const operations = await this.ownOperations();
    if (version !== this.countRefreshVersion) return;
    // IndexedDB and Capacitor callbacks may complete outside Angular's zone.
    // Emit inside it so the navbar badge updates without reopening the app.
    this.zone.run(() => {
      this.pendingCount$.next(operations.length);
      this.conflictCount$.next(operations.filter(operation =>
        operation.lastError?.startsWith('SYNC_CONFLICT:'),
      ).length);
    });
  }

  async getConflicts(): Promise<OfflineOperation[]> {
    return (await this.ownOperations()).filter(operation =>
      operation.lastError?.startsWith('SYNC_CONFLICT:'),
    );
  }

  async getPendingOperations(): Promise<OfflineOperation[]> {
    return this.ownOperations();
  }

  /** The queue is device-wide; another account's unsynced changes stay put
   * until that account signs in again (its writes would be denied here). */
  private ownOperations(): Promise<OfflineOperation[]> {
    return this.store.pendingOperationsFor(this.auth.currentUser?.uid);
  }

  /** Replays the local edit deliberately, without the stale revision check. */
  async keepLocalVersion(operation: OfflineOperation): Promise<void> {
    await this.store.enqueue({
      ...operation,
      baseUpdatedAt: null,
      lastError: undefined,
      attempts: 0,
      createdAt: this.store.nextOperationTimestamp(),
    });
    await this.refreshPendingCount();
    await this.sync();
  }

  /** Drops only the unsynced operation; the next online refresh supplies server data. */
  async useServerVersion(operation: OfflineOperation): Promise<void> {
    await this.store.removeOperation(operation.id);
    await this.refreshPendingCount();
  }

  async sync(): Promise<void> {
    if (this.syncing || !this.network.isOnline$.value) return;
    this.syncing = true;
    try {
      // Reload after each commit so an edit queued while a sale was being
      // uploaded is processed immediately after that sale.
      while (this.network.isOnline$.value) {
        const operation = (await this.ownOperations())[0];
        if (!operation) break;
        if (!this.network.isOnline$.value) break;
        this.store.replayingOperationId = operation.id;
        try {
          // A replay that the server never answers (partial outage) would
          // otherwise leave `syncing` stuck on until the app restarts.
          await withWriteTimeout(this.apply(operation), operation.kind === 'uploadVoucher'
            ? VOUCHER_UPLOAD_TIMEOUT_MS
            : SYNC_OPERATION_TIMEOUT_MS);
          await this.store.removeOperation(operation.id);
        } catch (error) {
          await this.store.markFailed(operation, error);
          // The server stopped answering: go back to offline mode; the next
          // successful connectivity check resumes the queue. Retrying is safe:
          // every queued write is idempotent (same path, same data).
          if (error instanceof WriteTimeoutError) this.network.markServerUnavailable();
          // Preserve write order: an update after a failed create cannot run yet.
          break;
        } finally {
          this.store.replayingOperationId = null;
        }
      }
    } finally {
      this.syncing = false;
      await this.refreshPendingCount();
    }
  }

  private apply(operation: OfflineOperation): Promise<void> {
    const target = ref(this.db, operation.path);
    switch (operation.kind) {
      case 'set': return set(target, operation.payload || {});
      case 'stockSaleSet':
      case 'stockSaleUpdate': return this.incomeService.applyQueuedProductSale(operation);
      case 'setIfMissing': return this.setIfMissing(target, operation.payload || {});
      case 'update': return this.applySharedUpdate(operation, target);
      case 'remove': return this.applySharedRemove(operation, target);
      case 'uploadVoucher': return this.uploadVoucher(operation, target);
    }
  }

  /** A locally provisioned account must never overwrite an RTDB profile
   * which happened to exist on the server but was unreachable at login. */
  private async setIfMissing(target: ReturnType<typeof ref>, payload: Record<string, unknown>): Promise<void> {
    const current = await get(target);
    if (!current.exists()) await set(target, payload);
  }

  private async assertNoSharedConflict(operation: OfflineOperation, target: ReturnType<typeof ref>): Promise<void> {
    if (!operation.sharedSpaceId || !operation.baseUpdatedAt) return;
    const current = await get(target);
    const serverRevision = (current.val()?.updatedAt || current.val()?.createdAt) as string | undefined;
    // Our own write already landed (e.g. an earlier replay timed out after
    // the server applied it): not a conflict with another device.
    if (serverRevision && serverRevision === operation.payload?.['updatedAt']) return;
    if (serverRevision && serverRevision !== operation.baseUpdatedAt) {
      throw new Error('SYNC_CONFLICT: This shared record changed on another device.');
    }
  }

  private async applySharedUpdate(operation: OfflineOperation, target: ReturnType<typeof ref>): Promise<void> {
    await this.assertNoSharedConflict(operation, target);
    await update(target, operation.payload || {});
  }

  private async applySharedRemove(operation: OfflineOperation, target: ReturnType<typeof ref>): Promise<void> {
    await this.assertNoSharedConflict(operation, target);
    await remove(target);
  }

  private async uploadVoucher(operation: OfflineOperation, target: ReturnType<typeof ref>): Promise<void> {
    const payload = operation.payload as {
      voucherId?: string;
      userId?: string;
      cacheScope?: string;
      fileKeys?: string[];
      cloudinaryFolder?: string;
      voucher?: Record<string, unknown>;
    } | undefined;
    if (!payload?.voucherId || !payload.userId || !payload.fileKeys?.length || !payload.voucher) {
      throw new Error('Invalid offline voucher upload operation.');
    }

    const uploads = await Promise.all(payload.fileKeys.map(async (key) => {
      const blob = await this.store.getBlob(key);
      if (!blob) throw new Error('Voucher image is no longer available on this device.');
      const body = new FormData();
      body.append('file', blob, 'voucher.jpg');
      body.append('upload_preset', environment.cloudinary.uploadPreset);
      body.append('folder', payload.cloudinaryFolder || `vouchers/users/${payload.userId}`);
      const response = await fetch(
        `https://api.cloudinary.com/v1_1/${environment.cloudinary.cloudName}/image/upload`,
        { method: 'POST', body },
      );
      if (!response.ok) throw new Error(`Voucher upload failed (${response.status}).`);
      return response.json() as Promise<{ secure_url: string; public_id: string }>;
    }));

    const imageUrls = uploads.map(upload => upload.secure_url);
    const storagePaths = uploads.map(upload => upload.public_id);
    const voucher = {
      ...payload.voucher,
      imageUrl: imageUrls[0],
      imageUrls,
      imageCount: imageUrls.length,
      storagePath: storagePaths[0],
      storagePaths,
    };
    await set(target, voucher);
    await this.store.patchRecord(payload.cacheScope || payload.userId, 'vouchers', payload.voucherId, {
      ...voucher,
      offlineFileKeys: undefined,
      syncStatus: 'synced',
    });
    await Promise.all(payload.fileKeys.map(key => this.store.removeBlob(key)));
  }
}
