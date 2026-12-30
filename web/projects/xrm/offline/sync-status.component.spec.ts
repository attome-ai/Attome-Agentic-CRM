import { TestBed } from '@angular/core/testing';
import { newId } from '@attome/base';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryBackend, OfflineStore } from './offline-store';
import { OFFLINE_FILE_UPLOADER, OFFLINE_STORE, OfflineQueueService, OfflineUploadResult } from './offline-queue.service';
import { SyncStatusComponent } from './sync-status.component';
import { SyncService } from './sync.service';
import { openInTest } from '../testing/page';
import { pageProviders } from '../testing/page-providers';

describe('B18-T10 sync status and offline files', () => {
  let backend: MemoryBackend;
  let api: { post: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn> };
  let upload: ReturnType<typeof vi.fn<(t: unknown, f: File) => Promise<OfflineUploadResult>>>;

  beforeEach(() => {
    backend = new MemoryBackend();
    api = {
      post: vi.fn((path: string, body: { ops?: { client_op_id: string; id: string }[] }) =>
        path === '/api/v1/offline/pull'
          ? of({ upserts: [], removals: [], done: true })
          : of({ results: (body.ops ?? []).map(op => ({ client_op_id: op.client_op_id, status: 'applied', id: op.id })) })),
      get: vi.fn(() => of({ bundle_version: 'v1', max_days_offline: 30, entities: [] })),
    };
    upload = vi.fn(async () => ({ kind: 'clean', finalKey: 'files/clean/photo.jpg' }) as OfflineUploadResult);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        ...pageProviders(api),
        { provide: OFFLINE_STORE, useFactory: () => new OfflineStore(backend) },
        { provide: OFFLINE_FILE_UPLOADER, useValue: { upload } },
      ],
    });
  });

  afterEach(() => TestBed.inject(SyncService).stop());

  it('is only a sign while all is sent, and says in words how many changes wait', async () => {
    const queue = TestBed.inject(OfflineQueueService);
    const sync = TestBed.inject(SyncService);
    sync.active.set(true);
    const { find, text, press, settle } = await openInTest(SyncStatusComponent, {});
    expect([text('[data-testid="sync-status"]'), find('[data-testid="sync-status"]').getAttribute('aria-label')]).toEqual(['', 'offline.status.online']);
    await queue.enqueue({ kind: 'create', entity: 'task', id: newId(), changed: { subject: 'One' } });
    await queue.enqueue({ kind: 'create', entity: 'task', id: newId(), changed: { subject: 'Two' } });
    await settle();
    expect(text('[data-testid="sync-status"]')).toBe('offline.status.short offline.status.online 2');

    await press('[data-testid="sync-status"]');
    expect(text('[data-testid="sync-status-waiting"]')).toBe('offline.status.waiting 2 2');
    expect(text('.stand')).toContain('offline.status.never');
    sync.setDevice('device-1');
    await press('[data-testid="sync-now"]');
    await vi.waitFor(() => expect([queue.waiting(), sync.syncing()]).toEqual([0, false]));
    await settle();
    expect(text('.stand')).toContain('offline.status.lastSync');
  });

  it('says when this device is offline', async () => {
    TestBed.inject(SyncService).active.set(true);
    const { text, settle } = await openInTest(SyncStatusComponent, {});
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    globalThis.dispatchEvent(new Event('offline'));
    await settle();
    expect(text('[data-testid="sync-status"]')).toBe('offline.status.offline');
    vi.restoreAllMocks();
  });

  it('is not there until syncing starts', async () => {
    const { has } = await openInTest(SyncStatusComponent, {});
    expect(has('[data-testid="sync-status"]')).toBe(false);
  });

  it('file op waits for upload', async () => {
    const queue = TestBed.inject(OfflineQueueService);
    const sync = TestBed.inject(SyncService);
    const id = newId();
    const photo = new File([new Uint8Array([1, 2, 3])], 'photo.jpg', { type: 'image/jpeg' });
    await queue.enqueueWithFiles({ kind: 'create', entity: 'visit', id, changed: { subject: 'Site' } }, { photo });
    expect(await queue.size()).toBe(2);

    // The upload fails: nothing is pushed after it, and the file stays.
    upload.mockResolvedValueOnce({ kind: 'error', message: 'network' });
    sync.setDevice('device-1');
    expect(await sync.sync()).toBe(false);
    const pushed = api.post.mock.calls
      .filter(c => c[0] === '/api/v1/offline/push')
      .flatMap(c => (c[1] as { ops: { kind: string }[] }).ops);
    expect(pushed.map(op => op.kind)).toEqual([]);
    expect(await queue.size()).toBe(2);
    expect(await backend.keys('files')).toHaveLength(1);

    // Next time it uploads, the key replaces the file and both changes go.
    api.post.mockClear();
    expect(await sync.sync()).toBe(true);
    expect(upload).toHaveBeenLastCalledWith({ entityName: 'visit', recordId: id, fieldName: 'photo' }, expect.any(File));
    const ops = api.post.mock.calls
      .filter(c => c[0] === '/api/v1/offline/push')
      .flatMap(c => (c[1] as { ops: Record<string, unknown>[] }).ops);
    expect(ops.map(op => op['kind'])).toEqual(['create', 'update']);
    expect(ops[1]['changed']).toEqual({ photo: 'files/clean/photo.jpg' });
    expect(ops[1]['files']).toBeUndefined();
    expect(await queue.size()).toBe(0);
    expect(await backend.keys('files')).toHaveLength(0);
    expect(queue.waiting()).toBe(0);
  });

  it('a rejected file is a problem and drops the change', async () => {
    const queue = TestBed.inject(OfflineQueueService);
    const sync = TestBed.inject(SyncService);
    const photo = new File([new Uint8Array([9])], 'bad.exe');
    await queue.enqueueWithFiles(
      { kind: 'update', entity: 'visit', id: newId(), changed: { note: 'x' } }, { photo });
    upload.mockResolvedValueOnce({ kind: 'rejected', message: 'infected' });
    sync.setDevice('device-1');
    expect(await sync.sync()).toBe(true);
    expect(sync.problems()[0].result.code).toBe('file_rejected');
    expect(await queue.size()).toBe(0);
    expect(await backend.keys('files')).toHaveLength(0);
  });
});
