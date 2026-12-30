import { describe, expect, it, vi } from 'vitest';

import { AnyRecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import type { PersonRun } from './journey.service';
import { PersonPathComponent } from './person-path.component';

const RUN: PersonRun = {
  enrolment_id: 'e2', status: 'active', entered_at: '2026-11-01T08:00:00Z', ended_at: null, end_reason: null,
  steps: [
    { node_id: 'welcome', status: 'succeeded', started_at: '2026-11-01T08:00:00Z', completed_at: '2026-11-01T08:00:01Z' },
    { node_id: 'reminder', status: 'waiting', started_at: '2026-11-02T08:00:00Z', completed_at: null },
  ],
  blocks: [{ node_id: 'reminder', reason: 'frequency_cap', at: '2026-11-02T08:00:00Z' }],
};
const BEFORE: PersonRun = { ...RUN, enrolment_id: 'e1', entered_at: '2026-06-01T08:00:00Z', ended_at: '2026-06-09T08:00:00Z', end_reason: 'goal', steps: [], blocks: [] };
const NAMES = new Map([['welcome', 'Send the welcome email']]);

describe('one person in a journey (E8-T13)', () => {
  async function open(answers: Record<string, unknown>) {
    const page = adminPage('/api/v1/marketing/journeys/j1/', answers);
    const drawn = await openInTest(PersonPathComponent, { journeyId: 'j1', names: NAMES });
    const [shown, picked] = [vi.fn(), vi.fn()];
    drawn.fixture.componentInstance.shown.subscribe(shown);
    drawn.fixture.componentInstance.picked.subscribe(picked);
    drawn.part(AnyRecordPickerComponent).value.set({ entity: 'contact', id: 'p1' });
    await drawn.settle();
    return { ...page, ...drawn, shown, picked };
  }

  it('goes step by step in words, with why a step held them back', async () => {
    const { text, page, press, shown, picked } = await open({ 'people/p1/path': { items: [RUN] } });
    expect(text('[data-testid="path-end"]')).toMatch(/^journeyEditor\.since 1 Nov/);
    expect([...page.querySelectorAll('[data-testid="path-steps"] button')].map(one => one.textContent)).toEqual(['Send the welcome email', 'journeyEditor.goneStep']);
    expect(text('[data-held]')).toMatch(/^journeyEditor\.heldBack journeyEditor\.held\.frequency_cap/);
    // The page draws this run.
    expect(shown).toHaveBeenLastCalledWith(RUN);
    await press('[data-step="welcome"]');
    expect(picked).toHaveBeenCalledWith('welcome');
  });

  it('shows the newest time they were in it, and any other one that is chosen', async () => {
    const { page, text, type, shown } = await open({ 'people/p1/path': { items: [BEFORE, RUN] } });
    expect([...page.querySelectorAll<HTMLOptionElement>('[data-testid="path-run"] option')].map(one => one.value)).toEqual(['e2', 'e1']);
    await type('[data-testid="path-run"]', 'e1', 'change');
    expect(text('[data-testid="path-end"]')).toMatch(/^journeyEditor\.ended\.goal/);
    expect(text('[data-testid="path-steps"]')).toBe('journeyEditor.noSteps');
    expect(shown).toHaveBeenLastCalledWith(BEFORE);
  });

  // negative
  it('says so when they never were in it', async () => {
    const { text, shown } = await open({ 'people/p1/path': { items: [] } });
    expect(text('base-message')).toContain('journeyEditor.noRuns');
    expect(shown).not.toHaveBeenCalled();
  });

  // negative
  it('says so when that cannot be read, and asks again', async () => {
    const { all, text, press } = await open({});
    expect(text('base-message')).toContain('words for the error');
    all['people/p1/path'] = { items: [RUN] };
    await press('base-message button');
    expect(text('[data-testid="path-end"]')).toContain('journeyEditor.since');
  });
});
