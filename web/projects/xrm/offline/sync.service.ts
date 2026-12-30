import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { SdkService } from '@attome/base';
import { NewOp, OFFLINE_FILE_UPLOADER, OFFLINE_STORE, OfflineQueueService, QueuedOp } from './offline-queue.service';
import { OfflineProfileBundle, PROFILE_KEY } from './state-machine';
import { OfflineSearch } from './offline-search';

/** Most operations one push sends (the server's limit). */
export const PUSH_BATCH = 100;
const FIRST_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 5 * 60_000;
const PERIOD_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
/** Where the changes the server did not take are kept, in the store's `meta`. */
const PROBLEMS_KEY = 'problems';
/** Why a change was not taken when an earlier one to the same record was not. */
const WAITS = 'depends_on_failed';

/** One push result (`OpResult`). */
export interface PushResult {
  client_op_id: string;
  status: 'applied' | 'merged' | 'conflict' | 'rejected';
  id: string;
  row_version?: number;
  server_values?: Record<string, unknown>;
  code?: string;
  message?: string;
  link?: string;
}

/**
 * A change the server did not apply, with the change itself: a conflict
 * needs the person's own values to choose from (B18-T9).
 */
export interface SyncProblem {
  result: PushResult;
  op: QueuedOp;
}

interface PullAnswer {
  upserts: { entity: string; record: Record<string, unknown> & { id?: string } }[];
  removals: { entity: string; id: string }[];
  done: boolean;
}

/** An operation as the server takes it: everything but the local sequence and files. */
function withoutSeq(op: QueuedOp): Omit<QueuedOp, 'seq' | 'files'> {
  const { seq, files, ...rest } = op;
  void seq;
  void files;
  return rest;
}

/** `kept` without the changes in `gone`. */
function without(kept: readonly SyncProblem[], gone: readonly SyncProblem[]): SyncProblem[] {
  const ids = new Set(gone.map(({ op }) => op.client_op_id));
  return kept.filter(({ op }) => !ids.has(op.client_op_id));
}

/** The next wait after a failure: doubling from 2 s, at most 5 minutes. Pure. */
export function nextBackoff(previous: number): number {
  return previous <= 0 ? FIRST_BACKOFF_MS : Math.min(previous * 2, MAX_BACKOFF_MS);
}

/** Whether a device last synced too long ago to keep its data. Pure. */
export function expired(lastSyncAt: number | null, maxDaysOffline: number | null, now: number): boolean {
  return lastSyncAt !== null && maxDaysOffline !== null && maxDaysOffline > 0
    && now - lastSyncAt > maxDaysOffline * DAY_MS;
}

/**
 * B18-T6: keeps the device and the server in step. When the device comes
 * online, when the app returns to the foreground, and every five minutes, it
 * pushes the queue in order (in batches of 100), then pulls until the server
 * says it is done. A network failure waits and tries again — 2 s, doubling to
 * 5 minutes — with the same operations and ids; nothing is ever reordered. A
 * device that has not synced within its profile's `max_days_offline` wipes
 * everything it holds. After the pull it refreshes the offline profile
 * (B18-T13: the state models a device follows offline, and that limit),
 * keeping it only when its `bundle_version` changed.
 */
@Injectable({ providedIn: 'root' })
export class SyncService {
  private readonly sdk = inject(SdkService);
  private readonly store = inject(OFFLINE_STORE);
  private readonly queue = inject(OfflineQueueService);
  /** B18-T11: the device search, indexed again after each pull. */
  private readonly search = inject(OfflineSearch);
  /** B18-T10: uploads files captured offline; without it a change with files waits. */
  private readonly uploader = inject(OFFLINE_FILE_UPLOADER, { optional: true });

  readonly syncing = signal(false);
  /** B18-T10: syncing has started for a registered device. */
  readonly active = signal(false);
  /** Changes the server refused or that clashed. They stay on the device until the person settles them. */
  readonly problems = signal<SyncProblem[]>([]);
  /** B18-T10: when the last full sync finished (epoch ms), for the header. */
  readonly lastSyncAt = signal<number | null>(null);
  readonly lastError = signal<string | null>(null);

  private deviceId: string | null = null;
  private backoff = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private periodTimer: ReturnType<typeof setInterval> | null = null;
  private readonly onOnline = () => void this.sync();
  private readonly onVisible = () => {
    if (globalThis.document?.visibilityState === 'visible') void this.sync();
  };

  /** The registered device this store belongs to. */
  setDevice(deviceId: string): void {
    this.deviceId = deviceId;
  }

  /**
   * B18-T14: starts syncing for the registered device when its person has an
   * offline profile (`GET /api/v1/offline/profile` answers); without one (the
   * offline module off, or no profile for their roles) nothing runs, so no
   * sync loop retries against a deployment that has none. Whether it runs.
   */
  async startIfProfiled(deviceId: string): Promise<boolean> {
    if (this.active()) return true;
    try {
      await firstValueFrom(this.sdk.get<OfflineProfileBundle>('/api/v1/offline/profile'));
    } catch {
      return false;
    }
    this.start(deviceId);
    return true;
  }

  /** Starts syncing for the registered device. */
  start(deviceId: string): void {
    this.setDevice(deviceId);
    this.active.set(true);
    globalThis.addEventListener?.('online', this.onOnline);
    globalThis.document?.addEventListener('visibilitychange', this.onVisible);
    this.periodTimer = setInterval(() => void this.sync(), PERIOD_MS);
    void this.store.get<number>('meta', 'lastSyncAt').then(at => this.lastSyncAt.set(at ?? null)).catch(() => undefined);
    void this.queue.recount().catch(() => undefined);
    void this.keep(kept => kept).catch(() => undefined);
    void this.sync();
  }

  stop(): void {
    this.active.set(false);
    globalThis.removeEventListener?.('online', this.onOnline);
    globalThis.document?.removeEventListener('visibilitychange', this.onVisible);
    if (this.periodTimer) clearInterval(this.periodTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.periodTimer = null;
    this.retryTimer = null;
  }

  /** One sync; true when it reached the end. */
  async sync(now: number = Date.now()): Promise<boolean> {
    if (!this.deviceId || this.syncing()) return false;
    this.syncing.set(true);
    try {
      const last = await this.store.get<number>('meta', 'lastSyncAt');
      const maxDays = await this.store.get<number>('meta', 'maxDaysOffline');
      if (expired(last, maxDays, now)) {
        await this.store.wipe();
        await this.queue.recount();
        this.problems.set([]);
        this.lastError.set('expired');
        return false;
      }
      await this.pushAll();
      await this.pullAll();
      await this.search.rebuild();
      await this.refreshProfile();
      await this.store.put('meta', 'lastSyncAt', now);
      this.lastSyncAt.set(now);
      this.backoff = 0;
      this.lastError.set(null);
      return true;
    } catch (e) {
      // Kept as queued, same ids; tried again later.
      this.lastError.set(String((e as { message?: string })?.message ?? e));
      this.backoff = nextBackoff(this.backoff);
      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => void this.sync(), this.backoff);
      return false;
    } finally {
      this.syncing.set(false);
    }
  }

  private async pushAll(): Promise<void> {
    for (;;) {
      const pending = (await this.queue.pending()).slice(0, PUSH_BATCH);
      if (!pending.length) return;
      // B18-T10: files first, in order; a failed upload stops the push here
      // (nothing is reordered) and the next sync tries again.
      const batch: QueuedOp[] = [];
      for (const op of pending) {
        const ready = op.files && Object.keys(op.files).length ? await this.uploadFiles(op) : op;
        if (ready) batch.push(ready);
      }
      if (!batch.length) continue;
      const answer = await firstValueFrom(this.sdk.post<{ results: PushResult[] }>(
        '/api/v1/offline/push',
        { body: {
        device_id: this.deviceId,
        ops: batch.map(withoutSeq),
        queue_size: await this.queue.size(),
      } },
      ));
      const byId = new Map(batch.map(op => [op.client_op_id, op]));
      const answered = answer.results.flatMap(result => {
        const op = byId.get(result.client_op_id);
        return op ? [{ result, op }] : [];
      });
      // Kept before it leaves the queue, so closing the page in between loses nothing.
      await this.add(answered.filter(({ result }) => result.status === 'conflict' || result.status === 'rejected'));
      for (const { op } of answered) await this.queue.remove(op.seq);
    }
  }

  /**
   * B18-T10: uploads a change's files and puts each uploaded key in its
   * `changed`; the change is saved after each file, so a retry never uploads
   * one twice. A file the scan rejects is a problem for the person and drops
   * the change; any other failure throws, keeping the change queued.
   */
  private async uploadFiles(op: QueuedOp): Promise<QueuedOp | null> {
    let current = op;
    for (const [field, key] of Object.entries(op.files ?? {})) {
      const file = await this.queue.file(key);
      if (file) {
        if (!this.uploader) throw new Error('offline files cannot be uploaded on this device');
        const result = await this.uploader.upload(
          { entityName: op.entity, recordId: op.id, fieldName: field }, file,
        );
        if (result.kind === 'error') throw new Error(result.message);
        if (result.kind === 'rejected') {
          await this.add([{
            op: current,
            result: {
              client_op_id: current.client_op_id, status: 'rejected', id: current.id,
              code: 'file_rejected', message: result.message,
            },
          }]);
          for (const other of Object.values(op.files ?? {})) await this.queue.removeFile(other);
          await this.queue.remove(current.seq);
          return null;
        }
        current = { ...current, changed: { ...(current.changed ?? {}), [field]: result.finalKey } };
      }
      const rest = { ...(current.files ?? {}) };
      delete rest[field];
      current = { ...current, files: rest };
      await this.queue.update(current);
      await this.queue.removeFile(key);
    }
    return current;
  }

  /**
   * Sends a change after all: the one that settles a clash, or a refused one
   * as it was. What waited for it to go first follows it.
   */
  async send(problem: SyncProblem, change: NewOp = problem.op): Promise<void> {
    const followers = this.problems().filter(({ op, result }) =>
      op.client_op_id !== problem.op.client_op_id && op.entity === problem.op.entity && op.id === problem.op.id && result.code === WAITS);
    for (const op of [change, ...followers.map(one => one.op)]) await this.queue.enqueue(op);
    await this.remove([problem, ...followers]);
    await this.sync();
  }

  /** Gives a change up: what was entered is gone. */
  drop(problem: SyncProblem): Promise<void> {
    return this.remove([problem]);
  }

  private add(problems: readonly SyncProblem[]): Promise<void> {
    return problems.length ? this.keep(kept => [...without(kept, problems), ...problems]) : Promise.resolve();
  }

  private remove(problems: readonly SyncProblem[]): Promise<void> {
    return this.keep(kept => without(kept, problems));
  }

  /** Changes what is kept on the device; another tab may have changed it too. */
  private async keep(change: (kept: SyncProblem[]) => SyncProblem[]): Promise<void> {
    const before = (await this.store.get<SyncProblem[]>('meta', PROBLEMS_KEY)) ?? [];
    const now = change(before);
    if (now !== before) await this.store.put('meta', PROBLEMS_KEY, now);
    this.problems.set(now);
  }

  /** The offline profile, kept when it changed; none (404) or a failure keeps the last one. */
  private async refreshProfile(): Promise<void> {
    let profile: OfflineProfileBundle;
    try {
      profile = await firstValueFrom(this.sdk.get<OfflineProfileBundle>('/api/v1/offline/profile'));
    } catch {
      return;
    }
    const kept = await this.store.get<OfflineProfileBundle>('meta', PROFILE_KEY);
    if (kept?.bundle_version === profile.bundle_version) return;
    await this.store.put('meta', PROFILE_KEY, profile);
    await this.store.put('meta', 'maxDaysOffline', profile.max_days_offline ?? null);
  }

  private async pullAll(): Promise<void> {
    for (let page = 0; page < 1000; page++) {
      const answer = await firstValueFrom(
        this.sdk.post<PullAnswer>('/api/v1/offline/pull', { body: { device_id: this.deviceId } }),
      );
      for (const u of answer.upserts) {
        if (u.record?.id) await this.store.putRecord(u.entity, String(u.record.id), u.record);
      }
      for (const r of answer.removals) await this.store.deleteRecord(r.entity, r.id);
      if (answer.done) return;
    }
  }
}
