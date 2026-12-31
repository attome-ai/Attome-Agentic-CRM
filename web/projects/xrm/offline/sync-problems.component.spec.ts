import { ConfirmService } from '@attome/base/dialog';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { RecordChangeNotifier } from '@attome/xrm/core/entity/data';
import { testField } from '../testing/list';
import { openInTest } from '../testing/page';
import { pageProviders } from '../testing/page-providers';
import { clashOf, settled } from './clash';
import { MemoryBackend, OfflineStore } from './offline-store';
import { OFFLINE_STORE, QueuedOp } from './offline-queue.service';
import { SyncProblemsComponent } from './sync-problems.component';
import { PushResult, SyncProblem, SyncService } from './sync.service';

const ID = '01a29c90-84c7-787f-abc6-9381bea4f8ad';

function problem(client_op_id: string, result: Partial<PushResult>, op: Partial<QueuedOp> = {}): SyncProblem {
  const kept = { seq: 1, client_op_id, kind: 'update' as const, entity: 'visit', id: ID, base_row_version: 2, ...op };
  return { op: kept, result: { client_op_id, status: 'rejected', id: kept.id, ...result } };
}

const clashing = problem('clash', { status: 'conflict', row_version: 5, server_values: { notes: 'Checked by phone', status: 'planned' } }, {
  changed: { notes: 'Pump replaced', status: 'done', minutes: 40 }, base_values: { notes: 'Pump', status: 'on_site', minutes: 0 },
});

async function open(problems: SyncProblem[], sure = true) {
  const store = new OfflineStore(new MemoryBackend());
  await store.put('meta', 'problems', problems);
  const post = vi.fn((path: string, body: { ops?: QueuedOp[] }) => of(path === '/api/v1/offline/push'
    ? { results: (body.ops ?? []).map(op => ({ client_op_id: op.client_op_id, status: 'applied', id: op.id })) }
    : { upserts: [], removals: [], done: true, names: [], types: {} }));
  const get = vi.fn((path: string) => of(path.includes('/schema/') ? {
    name: 'visit', plural_name: 'visits',
    fields: [testField('notes', 'text', { display_name: 'Notes' }), testField('status', 'text', { display_name: 'Status' }), testField('amount', 'number', { display_name: 'Amount' })],
  } : { bundle_version: 'v1', max_days_offline: 30, entities: [] }));
  TestBed.configureTestingModule({
    providers: [
      ...pageProviders({ get, post }),
      { provide: OFFLINE_STORE, useValue: store },
      { provide: ConfirmService, useValue: { confirm: async () => sure } },
    ],
  });
  const sync = TestBed.inject(SyncService);
  sync.start('device-1');
  await vi.waitFor(() => expect([sync.problems().length, sync.syncing()]).toEqual([problems.length, false]));
  const page = await openInTest(SyncProblemsComponent, {});
  if (problems.length) await page.press('[data-testid="offline-problems-open"]');
  await page.settle();
  /** The changes that went out, without what the queue adds. */
  const sent = () => post.mock.calls.filter(([path]) => path === '/api/v1/offline/push')
    .flatMap(([, body]) => body.ops ?? []).map(({ kind, id, base_row_version, changed, base_values }) => ({ kind, id, base_row_version, changed, base_values }));
  return { ...page, sync, store, sent };
}

describe('changes made offline that are not saved', () => {
  afterEach(() => TestBed.inject(SyncService).stop());

  it('says nothing while every change went through', async () => {
    const { has } = await open([]);
    expect(has('.notice')).toBe(false);
  });

  it('says which change of which record it is, what was entered and why it is not saved', async () => {
    const { text, find } = await open([
      clashing,
      problem('refused', { code: 'invalid', message: 'amount must be positive' }, { changed: { amount: -1 } }),
      problem('new', { code: 'invalid', message: 'notes is required' }, { kind: 'create', changed: { amount: 3, notes: '', about: null, tags: ['a'] } }),
      problem('gone', { code: 'forbidden' }, { kind: 'delete' }),
    ]);
    expect(text('.notice p')).toBe('offline.unsaved.notice 4 4');
    expect(text('[data-problem="clash"]')).toContain(`name of ${ID}`);
    expect(text('[data-problem="clash"]')).toContain('Notes: Pump replaced · Status: done');
    expect(text('[data-problem="clash"] [data-why]')).toBe('offline.unsaved.why.conflict');
    expect(text('[data-problem="refused"]')).toContain('Amount: -1');
    expect(text('[data-problem="refused"] [data-why]')).toBe('amount must be positive');
    expect(text('[data-problem="new"]')).toContain('offline.unsaved.created visit');
    expect(text('[data-problem="gone"]')).toContain('offline.unsaved.deleted');
    expect(text('[data-problem="gone"] [data-why]')).toBe('offline.unsaved.why.forbidden');
    // A new record is corrected in an empty form that holds what was entered.
    expect(find('[data-problem="new"] [data-correct]').getAttribute('href')).toBe('/xrm/entity/visit/form?amount=3');
  });

  it('forgets a refused new record once it is saved from the form with its entries, and not before', async () => {
    const { press, sync, settle } = await open([problem('new', { code: 'invalid', message: 'notes is required' }, { kind: 'create', changed: { amount: 3 } })]);
    const saved = TestBed.inject(RecordChangeNotifier);
    const at = vi.spyOn(TestBed.inject(Router), 'url', 'get');
    await press('[data-correct]');
    // Another new record says nothing about this one.
    at.mockReturnValue('/xrm/entity/visit/form');
    saved.tellCreated('visit', 'v1');
    await settle();
    expect(sync.problems()).toHaveLength(1);
    at.mockReturnValue('/xrm/entity/visit/form?amount=3');
    saved.tellCreated('visit', 'v2');
    await vi.waitFor(() => expect(sync.problems()).toEqual([]));
  });

  it('asks which value stays, chooses none by itself, and sends what was chosen', async () => {
    const { press, find, sent, sync, has } = await open([clashing]);
    await press('[data-choose]');
    const save = () => find('[data-conflict-confirm]') as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    await press('[data-conflict-pick="notes:mine"]');
    expect(save().disabled).toBe(true);
    await press('[data-conflict-pick="status:theirs"]');
    await press('[data-conflict-confirm]');
    await vi.waitFor(() => expect(sync.problems()).toEqual([]));
    expect(sent()).toEqual([{
      kind: 'update', id: ID, base_row_version: 5,
      changed: { notes: 'Pump replaced', status: 'planned', minutes: 40 },
      base_values: { notes: 'Checked by phone', status: 'planned', minutes: 0 },
    }]);
    expect(has('.notice')).toBe(false);
  });

  it('keeps the clash when the question is closed', async () => {
    const { press, sync, store, has } = await open([clashing]);
    await press('[data-choose]');
    await press('[data-conflict-cancel]');
    expect([has('xrm-conflict-dialog'), sync.problems().length]).toEqual([false, 1]);
    expect(await store.get('meta', 'problems')).toHaveLength(1);
  });

  it('sends a refused change again, and with it what waited for it', async () => {
    const waiting = problem('later', { code: 'depends_on_failed' }, { changed: { notes: 'Later' } });
    const other = problem('other', { code: 'depends_on_failed' }, { id: '01a29c90-84c7-787f-abc6-000000000000', changed: { notes: 'Other' } });
    const { press, sent, sync } = await open([problem('first', { code: 'forbidden' }, { changed: { notes: 'First' } }), waiting, other]);
    await press('[data-problem="first"] [data-again]');
    await vi.waitFor(() => expect(sync.problems().map(one => one.op.client_op_id)).toEqual(['other']));
    await vi.waitFor(() => expect(sent().map(op => op.changed)).toEqual([{ notes: 'First' }, { notes: 'Later' }]));
  });

  it('gives a change up only when somebody agrees to lose it', async () => {
    const no = await open([clashing], false);
    await no.press('[data-give-up]');
    expect(no.sync.problems()).toHaveLength(1);
    TestBed.inject(SyncService).stop();
    TestBed.resetTestingModule();
    const { press, sync, store, sent } = await open([clashing]);
    await press('[data-give-up]');
    await vi.waitFor(() => expect(sync.problems()).toEqual([]));
    expect(await store.get('meta', 'problems')).toEqual([]);
    expect(sent()).toEqual([]);
  });
});

describe('a clash', () => {
  it('names the fields both changed, and settles with one side in each', () => {
    expect(clashOf(clashing).changedAttributes.map(change => [change.name, change.their_value])).toEqual([['notes', 'Checked by phone'], ['status', 'planned']]);
    expect(settled(clashing, { notes: 'theirs', status: 'theirs' }).changed).toEqual({ notes: 'Checked by phone', status: 'planned', minutes: 40 });
    expect(settled(clashing, { notes: 'mine', status: 'mine' }).changed).toEqual(clashing.op.changed);
  });
});
