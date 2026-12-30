import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { SdkService } from '@attome/base';
import { EntityService } from '@attome/xrm/core/entity/data';

import { Activities, type Activity, activityIcon, isOverdue, joinLink, over, toDo } from './activities';

const START = '2026-11-02T09:00:00Z';
const at = (moment: string) => Date.parse(moment);
const activity = (id: string, part: Partial<Activity> = {}): Activity =>
  ({ id, version: 1, kind: 'task', subject: id, status: 'open', due: null, finished: null, owner: null, minutes: null, link: null, ...part });

function setUp() {
  const records = {
    list: vi.fn().mockReturnValue(of({ data: [], meta: { total: 0 } })),
    create: vi.fn().mockImplementation((_: string, { subject }: { subject: string }) => of({ id: `new ${subject}`, row_version: 4 })),
    update: vi.fn().mockReturnValue(of({})),
  };
  const post = vi.fn().mockReturnValue(of({ provider: 'zoom', id: 'z-9', join_url: 'https://zoom.example/j/9' }));
  TestBed.configureTestingModule({ providers: [{ provide: EntityService, useValue: records }, { provide: SdkService, useValue: { post } }] });
  return { activities: TestBed.inject(Activities), records, post };
}

const ABOUT = { entity: 'contact', id: 'c1' };

describe('the activities of a record', () => {
  it('puts what is due first on top and what has no day at the end', () => {
    const rows = [
      activity('b no day'), activity('a no day'), activity('later', { due: '2026-11-05T09:00:00Z' }), activity('soon', { due: START }),
      activity('old', { status: 'completed', finished: '2026-10-01T09:00:00Z' }), activity('new', { status: 'cancelled', finished: '2026-10-09T09:00:00Z' }),
    ];
    expect(toDo(rows).map(row => row.id)).toEqual(['soon', 'later', 'a no day', 'b no day']);
    expect(over(rows).map(row => row.id)).toEqual(['new', 'old']);
  });

  it('calls only an open one late', () => {
    const now = at('2026-11-02T10:00:00Z');
    expect(isOverdue({ status: 'open', due: START }, now)).toBe(true);
    expect(isOverdue({ status: 'completed', due: START }, now)).toBe(false);
    expect(isOverdue({ status: 'open', due: null }, now)).toBe(false);
  });

  it('opens the way into a meeting a quarter of an hour early, until it ends, and only for an address of the web', () => {
    const meeting = { status: 'open', link: 'https://zoom.example/j/9', due: START, minutes: 30 };
    const open = (part: Partial<typeof meeting> | { due: null }, now = START) => joinLink({ ...meeting, ...part }, at(now)) !== null;
    expect([open({}, '2026-11-02T08:40:00Z'), open({}, '2026-11-02T08:46:00Z'), open({}, '2026-11-02T09:29:00Z'), open({}, '2026-11-02T09:31:00Z')]).toEqual([false, true, true, false]);
    expect([open({ status: 'completed' }), open({ link: 'javascript:alert(1)' }), open({ link: 'soon' }), open({ due: null })]).toEqual([false, false, false, true]);
  });

  it('has a sign for every kind, also for one it does not know', () => {
    expect([activityIcon('phone_call'), activityIcon('visit'), activityIcon('site_audit')]).toEqual(['las la-phone', 'las la-map-marker', 'las la-tasks']);
  });

  it('asks for what is about the record and reads the fields by their names', async () => {
    const { activities, records } = setUp();
    records.list.mockReturnValue(of({
      data: [{ id: 'a1', row_version: 7, data: { subject: 'Call back', activity_type: 'phone_call', status: 'open', due_at: START, owner_ref: 'u1', duration_minutes: '15' } }],
      meta: { total: 9 },
    }));
    expect(await firstValueFrom(activities.of(ABOUT))).toEqual({
      total: 9,
      rows: [activity('a1', { version: 7, kind: 'phone_call', subject: 'Call back', due: START, owner: 'u1', minutes: 15 })],
    });
    expect(records.list).toHaveBeenCalledWith('activity', expect.objectContaining({
      filters: [{ field: 'entity_name', op: 'eq', value: 'contact' }, { field: 'record_id', op: 'eq', value: 'c1' }],
    }));
  });

  it('plans a task and a call on the record', async () => {
    const { activities, records } = setUp();
    await firstValueFrom(activities.plan(ABOUT, { kind: 'task', subject: 'Send the offer', due: null, key: 'k1' }));
    expect(records.create).toHaveBeenLastCalledWith('activity', { entity_name: 'contact', record_id: 'c1', activity_type: 'task', subject: 'Send the offer' }, { idempotencyKey: 'k1' });
    await firstValueFrom(activities.plan(ABOUT, { kind: 'phone_call', subject: 'Prices', due: START, key: 'k2' }));
    expect(records.create).toHaveBeenLastCalledWith('activity', { entity_name: 'contact', record_id: 'c1', activity_type: 'phone_call', subject: 'Prices', due_at: START, direction: 'outbound' }, { idempotencyKey: 'k2' });
  });

  it('sets a video meeting up with its service first, and keeps the way in', async () => {
    const { activities, records, post } = setUp();
    await firstValueFrom(activities.plan(ABOUT, { kind: 'meeting', subject: 'Kick-off', due: START, minutes: 45, video: 'zoom', key: 'k' }));
    expect(post).toHaveBeenCalledWith('/api/v1/me/meetings', { body: { provider: 'zoom', subject: 'Kick-off', start: START, end: '2026-11-02T09:45:00.000Z' } }, { idempotencyKey: 'k-meeting' });
    expect(records.create).toHaveBeenCalledWith('activity', expect.objectContaining({
      activity_type: 'meeting', duration_minutes: 45, meeting_provider: 'zoom', meeting_id: 'z-9', meeting_url: 'https://zoom.example/j/9',
    }), { idempotencyKey: 'k' });
  });

  it('needs no service for a meeting that is not held by video', async () => {
    const { activities, records, post } = setUp();
    await firstValueFrom(activities.plan(ABOUT, { kind: 'meeting', subject: 'Lunch', due: START, minutes: 60, video: null, key: 'k' }));
    expect(post).not.toHaveBeenCalled();
    expect(records.create).toHaveBeenCalledOnce();
  });

  // regression: a call logged in the history stayed open, and with a word for its kind that the record type does not know it was refused.
  it('writes a call down as done, and plans what comes next', async () => {
    const { activities, records } = setUp();
    await firstValueFrom(activities.logCall(ABOUT, {
      subject: 'Discovery', at: START, direction: 'inbound', minutes: 12, outcome: 'connected', notes: 'Wants two units', next: 'Send the offer', nextDue: '2026-11-04T09:00:00Z', key: 'k',
    }));
    expect(records.create.mock.calls).toEqual([
      ['activity', {
        entity_name: 'contact', record_id: 'c1', activity_type: 'phone_call', subject: 'Discovery', direction: 'inbound',
        duration_minutes: 12, outcome: 'connected', description: 'Wants two units',
      }, { idempotencyKey: 'k' }],
      ['activity', { entity_name: 'contact', record_id: 'c1', activity_type: 'task', subject: 'Send the offer', due_at: '2026-11-04T09:00:00Z' }, { idempotencyKey: 'k-next' }],
    ]);
    expect(records.update).toHaveBeenCalledWith('activity', 'new Discovery', { status: 'completed', completed_at: START }, 4, { idempotencyKey: 'k-done' });
  });

  it('plans nothing after a call that needs nothing more', async () => {
    const { activities, records } = setUp();
    await firstValueFrom(activities.logCall(ABOUT, { subject: 'Hello', at: START, direction: 'outbound', minutes: null, outcome: '', notes: '', next: '', nextDue: null, key: 'k' }));
    expect(records.create.mock.calls).toEqual([['activity', { entity_name: 'contact', record_id: 'c1', activity_type: 'phone_call', subject: 'Hello', direction: 'outbound' }, { idempotencyKey: 'k' }]]);
  });
});
