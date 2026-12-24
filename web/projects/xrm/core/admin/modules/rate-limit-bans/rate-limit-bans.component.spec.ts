import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { RateLimitBansComponent } from './rate-limit-bans.component';

describe('RateLimitBansComponent', () => {
  it('says who is blocked, why and for how long, and lets one in again', async () => {
    const get = vi.fn((_: string) => of({ items: [
      { bucket: 'ip:203.0.113.9', category: 'credential', seconds_left: 610 },
      { bucket: 'user:0190-a', category: null, seconds_left: 20 },
    ] }));
    const del = vi.fn((_: string) => of(undefined));
    TestBed.configureTestingModule({ imports: [RateLimitBansComponent], providers: pageProviders({ get, delete: del }) });
    const fixture = TestBed.createComponent(RateLimitBansComponent);
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    const rows = [...page.querySelectorAll('tbody tr')].map(row => row.textContent ?? '');
    for (const part of ['203.0.113.9', 'limitsPage.name.rate_limit.credential', '10 min']) expect(rows[0]).toContain(part);
    for (const part of ['name of 0190-a', '1 min']) expect(rows[1]).toContain(part);
    page.querySelector<HTMLButtonElement>('[data-lift="ip:203.0.113.9"]')?.click();
    expect(del).toHaveBeenCalledWith('/api/v1/admin/rate-limits/bans/ip%3A203.0.113.9');
    await fixture.whenStable();
    expect(get).toHaveBeenCalledTimes(2);
  });
});
