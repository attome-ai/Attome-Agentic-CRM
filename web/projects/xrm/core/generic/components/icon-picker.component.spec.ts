import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { openInTest } from '../../../testing/page';
import { pageProviders } from '../../../testing/page-providers';
import { IconPickerComponent } from './icon-picker.component';

const open = async (inputs: Record<string, unknown> = {}) => {
  TestBed.configureTestingModule({ providers: pageProviders({}) });
  return openInTest(IconPickerComponent, { icons: ['las la-truck', 'las la-hand-holding'], value: 'las la-truck', label: 'Icon', testId: 'icon', ...inputs });
};

describe('xrm-icon-picker', () => {
  it('shows the chosen icon, and every other one with its name once it is opened', async () => {
    const picker = await open();
    expect(picker.find('[data-testid="icon"]').getAttribute('aria-label')).toBe('Icon');
    expect(picker.has('[data-testid="icon"] .la-truck')).toBe(true);
    expect(picker.has('[data-icon]')).toBe(false);
    await picker.press('[data-testid="icon"]');
    const offered = [...picker.page.querySelectorAll('[data-icon]')].map(one => [one.getAttribute('aria-label'), one.getAttribute('aria-pressed')]);
    expect(offered).toEqual([['truck', 'true'], ['hand holding', 'false']]);
  });

  it('takes the icon that is pressed, and closes', async () => {
    const picker = await open();
    await picker.press('[data-testid="icon"]');
    await picker.press('[data-icon="las la-hand-holding"]');
    expect(picker.fixture.componentInstance.value()).toBe('las la-hand-holding');
    expect(picker.has('[data-icon]')).toBe(false);
  });

  it('stays shut where nothing may be changed', async () => {
    const picker = await open({ disabled: true });
    expect(picker.find<HTMLButtonElement>('[data-testid="icon"]').disabled).toBe(true);
  });
});
