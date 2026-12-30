import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { COUNTS_POLL_MS, JourneyCountsOverlayComponent, countsFor } from './journey-counts-overlay.component';
import type { JourneyCounts } from './journey.service';

const COUNTS: JourneyCounts = {
  definition_id: 'd1', enrolled: 1500, converted: 30, conversion: 0.02,
  nodes: [
    { definition_version_id: 'v1', node_id: 'welcome', entered: 900, waiting: 0, passed: 900, blocked: 0, exited: 0 },
    { definition_version_id: 'v2', node_id: 'welcome', entered: 1200, waiting: 3, passed: 1190, blocked: 7, exited: 0 },
    { definition_version_id: 'v2', node_id: 'reminder', entered: 400, waiting: 40, passed: 300, blocked: 0, exited: 60 },
  ],
};
const NODES = [{ id: 'welcome', ports: { x: 40, y: 100 } }, { id: 'reminder', ports: { x: 260, y: 10 } }, { id: 'goal', ports: { x: 480, y: 100 } }];

describe('the counts of a journey (E8-T13)', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] }));
  afterEach(() => vi.useRealTimers());

  async function open(answers: Record<string, unknown> = { counts: COUNTS }) {
    const page = adminPage('/api/v1/marketing/journeys/j1/', answers);
    const drawn = await openInTest(JourneyCountsOverlayComponent, { journeyId: 'j1', versionId: 'v2', nodes: NODES });
    const wait = async (ms: number) => { vi.advanceTimersByTime(ms); await drawn.settle(); };
    await wait(1);
    return { ...page, ...drawn, wait };
  }

  it('are those of the version that is drawn, else of the newest one', () => {
    expect(countsFor(COUNTS, 'v1').get('welcome')?.entered).toBe(900);
    expect(countsFor(COUNTS, 'draft').get('welcome')?.entered).toBe(1200);
    expect(countsFor(null, 'v1').size).toBe(0);
  });

  it('stand above their step, with what was held back or left only where there is any', async () => {
    const { page, find } = await open();
    const parts = (step: string) => [...page.querySelectorAll(`[data-step="${step}"] [data-count]`)].map(one => `${one.getAttribute('data-count')} ${one.textContent?.trim()}`);
    expect([parts('welcome'), parts('reminder'), parts('goal')]).toEqual([['entered 1,200', 'waiting 3', 'blocked 7'], ['entered 400', 'waiting 40', 'exited 60'], []]);
    expect(find('[data-step="welcome"]').style.insetBlockStart).toBe('74px');
    // A step at the very top keeps its count in the drawing.
    expect(find('[data-step="reminder"]').style.insetBlockStart).toBe('0px');
    expect(find('[data-step="welcome"] .sr-only').textContent).toContain('journeyEditor.counts.blocked 7');
  });

  it('are read again every ten seconds, and stay when that fails once', async () => {
    const { all, asked, has, wait } = await open();
    delete all['counts'];
    await wait(COUNTS_POLL_MS);
    expect([asked.length, has('[role="status"]'), has('[data-step="welcome"]')]).toEqual([2, true, true]);
    all['counts'] = COUNTS;
    await wait(COUNTS_POLL_MS);
    expect([asked.length, has('[role="status"]')]).toEqual([3, false]);
  });
});
