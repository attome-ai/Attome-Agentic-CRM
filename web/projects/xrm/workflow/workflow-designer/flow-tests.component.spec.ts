import { describe, expect, it, vi } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { FlowTestsComponent } from './flow-tests.component';

const PATH = 'definitions/d1/versions/v1/coverage';
const COVERAGE = {
  tests: [{ id: 'a', name: 'A new lead', blocking: true, passed: true, failures: [] }, { id: 'b', name: 'A lost one', blocking: false, passed: false, failures: ['It did not end.'] }],
  covered: ['t', 'c', 'yes'], uncovered: ['no', 'gone'],
};

describe('the tests of a flow', () => {
  async function open(answers: Record<string, unknown> = { [PATH]: COVERAGE }, ready = vi.fn(async () => true)) {
    const server = adminPage('/api/v1/workflow/', answers);
    const page = await openInTest(FlowTestsComponent, { definitionId: 'd1', versionId: 'v1', names: new Map([['no', 'Wait 2']]), ready });
    return { ...server, ...page, ready };
  }

  it('say which hold, how far they reach, and what none of them reaches', async () => {
    const page = await open();
    expect(page.asked).toEqual([]);
    await page.press('[data-testid="tests-run"]');
    expect(page.ready).toHaveBeenCalledOnce();
    expect([page.text('[data-test="a"]'), page.text('[data-test="b"]')]).toEqual([expect.stringMatching(/^A new lead ?flowDesigner\.tests\.holds$/), expect.stringMatching(/^A lost one ?It did not end\. ?flowDesigner\.tests\.fails$/)]);
    expect(page.text('[data-testid="tests-reach"]')).toBe('flowDesigner.tests.reach 3 5');
    const picked = vi.fn();
    page.fixture.componentInstance.picked.subscribe(picked);
    // A step that is not in the flow any more has no name to press.
    expect(page.page.querySelectorAll('[data-step]')).toHaveLength(1);
    await page.press('[data-step="no"]');
    expect(picked).toHaveBeenCalledWith('no');
  });

  // negative
  it('are none, cannot be read, or wait for what could not be saved', async () => {
    const none = await open({ [PATH]: { tests: [], covered: [], uncovered: ['t'] } });
    await none.press('[data-testid="tests-run"]');
    expect([none.has('[data-testid="tests-none"]'), none.has('[data-testid="tests-reach"]')]).toEqual([true, false]);
    none.all[PATH] = COVERAGE;
    await none.press('[data-testid="tests-again"]');
    expect(none.has('[data-test="a"]')).toBe(true);
    delete none.all[PATH];
    await none.press('[data-testid="tests-again"]');
    expect(none.text('base-message')).toContain('words for the error');
    none.ready.mockResolvedValue(false);
    const before = none.asked.length;
    await none.press('base-message button');
    expect(none.asked.length).toBe(before);
  });
});
