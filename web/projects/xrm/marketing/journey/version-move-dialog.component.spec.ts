import { describe, expect, it, vi } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { VersionMoveDialogComponent } from './version-move-dialog.component';

const WAITING = [
  { node_id: 'reminder', waiting_count: 40, exists_in_new: true, movable_count: 38 },
  { node_id: 'survey', waiting_count: 5, exists_in_new: false, movable_count: 0 },
];
const DONE = { journey_id: 'j1', version_id: 'v3', moved: 38, kept: 7 };

describe('publishing another version of a journey (E8-T13)', () => {
  async function open(items: unknown[] = WAITING, more: Record<string, unknown> = {}, refuse?: string) {
    const page = adminPage('/api/v1/marketing/journeys/j1/', { 'versions/v3/preview': { items }, 'post publish': DONE, ...more }, { refuse });
    const drawn = await openInTest(VersionMoveDialogComponent, { journeyId: 'j1', versionId: 'v3', names: new Map([['reminder', 'Wait: 3 days']]) });
    const [published, closed] = [vi.fn(), vi.fn()];
    drawn.fixture.componentInstance.published.subscribe(published);
    drawn.fixture.componentInstance.closed.subscribe(closed);
    return { ...page, ...drawn, published, closed };
  }

  it('says who waits where, and moves them when that is chosen', async () => {
    const page = await open();
    expect(page.rows('journey-waiting')).toEqual([expect.stringMatching(/^Wait: 3 days ?40 ?38$/), expect.stringMatching(/^journeyEditor\.goneStep ?5 ?journeyEditor\.notInNew$/)]);
    // How many could go on is said beside the choice.
    expect(page.text('fieldset')).toContain('journeyEditor.wayHint.move_matching 38 38');
    await page.press('input[value="move_matching"]');
    await page.press('[data-testid="journey-publish"]');
    expect(page.sent).toEqual([['post', 'publish', { version_id: 'v3', version_mode: 'move_matching' }]]);
    expect(page.published).toHaveBeenCalledExactlyOnceWith(DONE);
  });

  it('leaves everybody on the version they started when nothing else is chosen', async () => {
    const page = await open([]);
    expect([page.has('[data-testid="journey-nobody"]'), page.has('[data-testid="journey-waiting"]')]).toEqual([true, false]);
    await page.press('[data-testid="journey-publish"]');
    expect(page.sent[0][2]).toEqual({ version_id: 'v3', version_mode: 'finish_on_old' });
  });

  // negative
  it('stays open with the reason when it is refused', async () => {
    const page = await open(WAITING, {}, 'publish');
    await page.press('[data-testid="journey-publish"]');
    expect(page.text('base-outcome')).toContain('words for the error');
    expect(page.published).not.toHaveBeenCalled();
    expect(page.closed).not.toHaveBeenCalled();
  });
});
