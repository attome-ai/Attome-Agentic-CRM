import { TestBed } from '@angular/core/testing';
import { EntityService } from '@attome/xrm/core/entity/data';
import { AccessService } from '@attome/xrm/core/access/data';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { apiErrorOf } from '@attome/base';
import { openInTest } from '../../../../testing/page';
import { pageProviders } from '../../../../testing/page-providers';
import { ActivitiesPanelComponent } from './activities-panel.component';

const HOUR = 3_600_000;
const from = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
const row = (id: string, data: Record<string, unknown>) => ({ id, row_version: 3, data: { subject: id, activity_type: 'task', status: 'open', ...data } });

const ROWS = [
  row('Send the offer', { due_at: from(48), owner_ref: 'u-1' }),
  row('Ring them', { activity_type: 'phone_call', due_at: from(-2) }),
  row('Demo', { activity_type: 'meeting', due_at: from(0.1), meeting_url: 'https://zoom.example/j/9', duration_minutes: 30 }),
  row('First letter', { activity_type: 'email', status: 'completed', completed_at: from(-90) }),
];

async function open(part: { rows?: unknown[]; total?: number; rights?: string[]; list?: ReturnType<typeof vi.fn>; outcomes?: string[] } = {}) {
  const { rows = ROWS, rights = ['activity.create', 'activity.update'], outcomes = [] } = part;
  const records = {
    list: part.list ?? vi.fn().mockReturnValue(of({ data: rows, meta: { total: part.total ?? rows.length } })),
    create: vi.fn().mockReturnValue(of({ id: 'n1', row_version: 0 })),
    update: vi.fn().mockReturnValue(of({})),
    getSchema: vi.fn().mockReturnValue(of({ fields: outcomes.length ? [{ name: 'outcome', display_name: 'Outcome', field_type: 'choice', options: { choices: outcomes } }] : [] })),
  };
  const post = vi.fn().mockReturnValue(of({ provider: 'teams', id: 'm1', join_url: 'https://teams.example/j/1' }));
  TestBed.configureTestingModule({ providers: [
    ...pageProviders({ post }),
    { provide: EntityService, useValue: records },
    { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: (key: string) => rights.includes(key) } },
  ] });
  const tab = await openInTest(ActivitiesPanelComponent, { entityName: 'contact', recordId: 'c1' });
  const line = (id: string) => `[data-id="${id}"]`;
  return { ...tab, records, post, line, lines: (inside: string) => [...tab.page.querySelectorAll(`${inside} [data-testid="activity"]`)].map(one => one.getAttribute('data-id')) };
}

describe('the Activities tab', () => {
  it('lists what is to be done, the most urgent first, and folds away what is over', async () => {
    const { lines, text, has, line, find } = await open();
    expect(lines('section')).toEqual(['Ring them', 'Demo', 'Send the offer']);
    expect(lines('[data-testid="activities-over"]')).toEqual(['First letter']);
    expect(find<HTMLDetailsElement>('[data-testid="activities-over"]').open).toBe(false);
    expect([has(`${line('Ring them')} [data-overdue]`), has(`${line('Send the offer')} [data-overdue]`)]).toEqual([true, false]);
    expect(text(`${line('Ring them')} .row-note`)).toMatch(/^Phone call · /);
    expect(text(`${line('Send the offer')} .row-note`)).toContain('name of u-1');
    expect(find<HTMLAnchorElement>(`${line('Send the offer')} a`).getAttribute('href')).toBe('/xrm/entity/activity/form?id=Send%20the%20offer');
    expect(has(`${line('First letter')} [data-finish]`)).toBe(false);
  });

  it('opens the way into a meeting that is about to start', async () => {
    const { page, find, line } = await open();
    expect(page.querySelectorAll('[data-join]').length).toBe(1);
    expect(find<HTMLAnchorElement>(`${line('Demo')} [data-join]`).href).toBe('https://zoom.example/j/9');
    expect(find(`${line('Demo')} [data-join]`).getAttribute('rel')).toContain('noopener');
  });

  it('marks one as done with the version it was read in, says so and asks again', async () => {
    const { press, line, records, text } = await open();
    await press(`${line('Ring them')} [data-finish]`);
    expect(records.update).toHaveBeenCalledWith('activity', 'Ring them', { status: 'completed', completed_at: expect.any(String) }, 3, {});
    expect(text('[data-done]')).toBe('activitiesPanel.finished Ring them');
    expect(records.list).toHaveBeenCalledTimes(2);
  });

  it('plans a call', async () => {
    const { press, type, submit, has, records, text } = await open({ rows: [] });
    expect(has('[data-testid="activities-empty"]')).toBe(true);
    await press('[data-testid="activities-plan"]');
    expect(has('[data-save]:disabled')).toBe(true);
    await press('[data-kind="phone_call"]');
    await type('[data-subject]', '  Prices  ');
    await type('[data-at]', '2026-11-02T09:00');
    await submit('form');
    expect(records.create).toHaveBeenCalledWith('activity', {
      entity_name: 'contact', record_id: 'c1', activity_type: 'phone_call', subject: 'Prices', due_at: '2026-11-02T09:00:00.000Z', direction: 'outbound',
    }, { idempotencyKey: expect.any(String) });
    expect(text('[data-done]')).toBe('activitiesPanel.planned');
    expect(has('form')).toBe(false);
    expect(records.list).toHaveBeenCalledTimes(2);
  });

  it('needs the start of a meeting, and sets a video link up only when one is wanted', async () => {
    const { press, type, submit, has, records, post } = await open();
    await press('[data-testid="activities-plan"]');
    await press('[data-kind="meeting"]');
    await type('[data-subject]', 'Lunch');
    expect(has('[data-save]:disabled')).toBe(true);
    await type('[data-at]', '2026-11-02T12:00');
    expect(has('[data-save]:disabled')).toBe(false);
    await submit('form');
    expect(post).not.toHaveBeenCalled();
    expect(records.create).toHaveBeenLastCalledWith('activity', expect.objectContaining({ activity_type: 'meeting', duration_minutes: 30 }), expect.anything());
    await press('[data-testid="activities-plan"]');
    await press('[data-kind="meeting"]');
    await type('[data-subject]', 'Demo');
    await type('[data-at]', '2026-11-02T12:00');
    await type('[data-video]', 'teams', 'change');
    await submit('form');
    expect(post.mock.calls[0][0]).toBe('/api/v1/me/meetings');
    expect(records.create).toHaveBeenLastCalledWith('activity', expect.objectContaining({ meeting_url: 'https://teams.example/j/1' }), expect.anything());
  });

  it('writes a call down once, however often it is tried', async () => {
    const { press, type, submit, has, records } = await open();
    const sent = () => records.create.mock.calls.map(([, values, { idempotencyKey }]) => [values.subject, idempotencyKey]);
    await press('[data-testid="activities-log-call"]');
    await type('[data-subject]', 'Prices');
    // It is written down, but the answer that it is over does not come through.
    records.update.mockReturnValueOnce(throwError(() => new Error('gone')));
    await submit('form');
    expect(has('[data-failed]')).toBe(true);
    await submit('form');
    expect(has('form')).toBe(false);
    const [first, second] = sent();
    expect(second).toEqual(first);
    const [[, , done, , at], [, , doneAgain, , again]] = records.update.mock.calls;
    expect([again, doneAgain]).toEqual([at, done]);
    // Another call with the same words is another one.
    await press('[data-testid="activities-log-call"]');
    await type('[data-subject]', 'Prices');
    await submit('form');
    expect(sent()[2][1]).not.toBe(first[1]);
  });

  it('writes a call down with how it ended, and plans the next step', async () => {
    const { press, type, submit, has, records, text } = await open({ outcomes: ['connected', 'no_answer'] });
    await press('[data-testid="activities-log-call"]');
    expect(has('[data-kind]')).toBe(false);
    expect(text('[data-outcome]')).toBe('activitiesPanel.notSaidConnectedNo answer');
    await type('[data-outcome]', 'no_answer', 'change');
    await type('[data-direction]', 'inbound', 'change');
    expect(has('[data-next-due]')).toBe(false);
    await type('[data-next]', 'Try again');
    await type('[data-next-due]', '2026-11-03T09:00');
    await submit('form');
    expect(records.create.mock.calls.map(([, values]) => values)).toEqual([
      { entity_name: 'contact', record_id: 'c1', activity_type: 'phone_call', subject: 'Phone call', direction: 'inbound', outcome: 'no_answer' },
      { entity_name: 'contact', record_id: 'c1', activity_type: 'task', subject: 'Try again', due_at: '2026-11-03T09:00:00.000Z' },
    ]);
    expect(records.update).toHaveBeenCalledWith('activity', 'n1', { status: 'completed', completed_at: expect.any(String) }, 0, { idempotencyKey: expect.any(String) });
    expect(text('[data-done]')).toBe('activitiesPanel.logged');
  });

  it('keeps what was typed when it is refused, and says why', async () => {
    const { press, type, submit, find, records, text } = await open();
    records.create.mockReturnValue(throwError(() => apiErrorOf(422, { error: 'validation_failed' }, null)));
    await press('[data-testid="activities-plan"]');
    await type('[data-subject]', 'Prices');
    await submit('form');
    expect(text('[data-failed]')).toBe('words for the error');
    expect(find<HTMLInputElement>('[data-subject]').value).toBe('Prices');
  });

  it('offers only what this person may do', async () => {
    const { has } = await open({ rights: [] });
    expect([has('[data-testid="activities-plan"]'), has('[data-testid="activities-log-call"]'), has('[data-finish]')]).toEqual([false, false, false]);
  });

  it('starts another record without the form and without the rows of the one before', async () => {
    const { press, has, give, records, fixture } = await open();
    await press('[data-testid="activities-plan"]');
    records.list.mockReturnValue(of({ data: [], meta: { total: 0 } }));
    fixture.componentRef.setInput('recordId', 'c2');
    fixture.detectChanges();
    expect([has('form'), has('[data-testid="activity"]')]).toEqual([false, false]);
    await give({});
    expect(has('[data-testid="activities-empty"]')).toBe(true);
  });

  it('says that the newest are shown when there are more, and why nothing could be read', async () => {
    expect((await open({ total: 950 })).text('p.hint')).toBe('activitiesPanel.newest 4 950');
    TestBed.resetTestingModule();
    const refused = await open({ list: vi.fn().mockReturnValue(throwError(() => apiErrorOf(403, { error: 'forbidden' }, null))) });
    expect(refused.has('base-message')).toBe(true);
    expect(refused.has('[data-testid="activity"]')).toBe(false);
  });
});
