import { describe, expect, it, vi } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { RobotStepsComponent } from './robot-steps.component';

describe('what a robot does', () => {
  async function open(inputs: Record<string, unknown>) {
    adminPage('/none', {});
    const page = await openInTest(RobotStepsComponent, inputs);
    const changed = vi.fn();
    page.fixture.componentInstance.changed.subscribe(changed);
    return { ...page, changed };
  }

  it('is read step by step, and changed in a window of its own', async () => {
    const page = await open({ steps: [{ kind: 'goto', url: 'https://a.example' }, { kind: 'click', selector: '#go' }] });
    expect([...page.page.querySelectorAll('xrm-robot-steps > ol > li, :scope > ol > li')].map(one => one.textContent)).toEqual([expect.stringMatching(/^rpaEditor\.says\.goto https:\/\/a\.example/), expect.stringMatching(/^rpaEditor\.says\.click .*#go/)]);
    expect(page.has('[data-testid="rpa-editor"]')).toBe(false);
    await page.press('[data-testid="robot-open"]');
    await page.settle();
    await page.press('[data-testid="rpa-step"] [data-move="out"]');
    expect(page.changed).toHaveBeenLastCalledWith([{ kind: 'click', selector: '#go' }]);
  });

  it('is nothing once the last step is gone', async () => {
    const page = await open({ steps: [{ kind: 'screenshot' }] });
    await page.press('[data-testid="robot-open"]');
    await page.settle();
    await page.press('[data-testid="rpa-step"] [data-move="out"]');
    expect(page.changed).toHaveBeenLastCalledWith(undefined);
  });

  // negative
  it('is only read in a published version, and nothing is no reason to fail', async () => {
    const page = await open({ steps: 'odd', readonly: true });
    expect([page.has('[data-testid="robot-open"]'), page.text('p')]).toEqual([false, 'rpaEditor.none']);
  });
});
