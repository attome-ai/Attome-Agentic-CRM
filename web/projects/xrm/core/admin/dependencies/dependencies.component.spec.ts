import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { adminPage } from '../../../testing/admin';
import { openInTest } from '../../../testing/page';
import { DependenciesService } from '../data/services/dependencies.service';
import { DependenciesComponent } from './dependencies.component';

const REPORT = {
  capabilities: {
    gated_routes: [
      { capability: 'object_storage', state: 'available', consecutive_failures: 0, enforced: true },
      { capability: 'email', state: 'unavailable', consecutive_failures: 4, enforced: true },
    ],
  },
  outbound: [
    { service: 'object_storage', state: 'closed', error_rate: 0.02, retries_1h: 3, endpoints: 1 },
    { service: 'webhook', state: 'half_open', error_rate: null, retries_1h: 0, endpoints: 4 },
    { service: 'smtp', state: 'open', error_rate: 0.8, retries_1h: 12, endpoints: 1 },
  ],
};

describe('Connected services', () => {
  const open = async () => {
    adminPage('/none', {}, { providers: [{ provide: DependenciesService, useValue: { report: () => of(REPORT) } }] });
    return openInTest(DependenciesComponent);
  };
  /** The tones of the states in one table, from top to bottom. */
  const tones = (page: HTMLElement, table: string): (string | null)[] =>
    [...page.querySelectorAll(`[data-testid="${table}"] base-status [data-tone]`)].map(state => state.getAttribute('data-tone'));

  it('puts what does not answer first, in red', async () => {
    const { page, rows } = await open();
    expect(rows('parts')[0]).toContain('dependenciesAdmin.capabilityState.unavailable');
    expect(tones(page, 'parts')).toEqual(['danger', 'good']);
    expect(rows('services').map(row => row.split(' ')[0])).toEqual(['Smtp', 'Webhook', 'Object']);
    expect(tones(page, 'services')).toEqual(['danger', 'warning', 'good']);
  });

  it('says how often calls failed, and leads from webhooks to what was not delivered', async () => {
    const { page, rows } = await open();
    expect(rows('services')[0]).toContain('80');
    expect(rows('services')[1]).toContain('—');
    expect([...page.querySelectorAll('[data-testid="services"] a')].map(link => link.getAttribute('href'))).toEqual(['/xrm/admin/jobs/dead-letters']);
  });
});
