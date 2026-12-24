import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { type DeployEvent, DeploysComponent, durationSeconds } from './deploys.component';

const STOP: DeployEvent = {
  id: 'a', node: 'web-1:7865', version: '2.0.1', kind: 'drain', started_by: 'Sara Ali',
  started_at: '2026-10-15T08:00:00Z', finished_at: '2026-10-15T08:00:12Z', failed_requests: 3,
};
const START: DeployEvent = { ...STOP, id: 'b', kind: 'start', started_by: null, finished_at: '2026-10-15T08:05:00Z', failed_requests: null };

describe('DeploysComponent', () => {
  it('shows what a restart was, who asked for it, how long it took and what failed', async () => {
    TestBed.configureTestingModule({ imports: [DeploysComponent], providers: pageProviders({ get: vi.fn(() => of({ items: [STOP, START] })) }) });
    const fixture = TestBed.createComponent(DeploysComponent);
    await fixture.whenStable();
    fixture.detectChanges();
    const rows = [...(fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr')];
    for (const part of ['deploysPage.kinds.drain', 'Sara Ali', '12 seconds']) expect(rows[0].textContent).toContain(part);
    expect(rows[0].querySelector('.chip')?.textContent?.trim()).toBe('3');
    expect(rows[1].textContent).toContain('5 min');
    expect(rows[1].querySelector('.chip')).toBeNull();
  });

  it('a running step has no duration', () => {
    expect(durationSeconds({ ...STOP, finished_at: null })).toBeNull();
    expect(durationSeconds(STOP)).toBe(12);
  });
});
