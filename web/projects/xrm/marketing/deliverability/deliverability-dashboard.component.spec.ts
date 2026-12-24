import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { DeliverabilityDashboardComponent, largestProviders, rateSeries } from './deliverability-dashboard.component';
import { DeliverabilityOverview, DeliverabilityService, type ProviderDay } from './deliverability.service';
import { pageProviders } from '../../testing/page-providers';

const row = (day: string, provider: string, sent: number, bounced: number): ProviderDay => ({
  day, mailbox_provider: provider, sent, delivered: sent - bounced, bounced, complaints: 0,
});

describe('deliverability chart helpers (E6-T13)', () => {
  it('gives each provider a rate per day, null where nothing was sent', () => {
    const { days, series } = rateSeries([
      row('2026-10-02', 'outlook', 200, 2),
      row('2026-10-01', 'gmail', 100, 4),
      row('2026-10-02', 'gmail', 0, 0),
    ], 'bounced');
    expect(days).toEqual(['2026-10-01', '2026-10-02']);
    expect(series).toEqual([
      { provider: 'gmail', rates: [4, null] },
      { provider: 'outlook', rates: [null, 1] },
    ]);
  });

  it('keeps the largest providers and adds up the rest', () => {
    const rows = ['a', 'b', 'c', 'd', 'e'].map((name, i) => row('2026-10-01', name, 100 - i * 10, 1));
    expect(largestProviders(rows, 4, 'Other')).toEqual(rows);
    const folded = largestProviders(rows, 2, 'Other');
    expect(folded.map(r => r.mailbox_provider)).toEqual(['a', 'b', 'Other']);
    expect(folded[2]).toMatchObject({ sent: 80 + 70 + 60, bounced: 3 });
  });
});

const EMPTY: DeliverabilityOverview = {
  days: 30, bounce_limit: 2, complaint_limit: 0.3, providers: [], sends: [], alerts: [], blocklist: [], dmarc: [],
};

describe('DeliverabilityDashboardComponent (E6-T13)', () => {
  function render(overview: DeliverabilityOverview) {
    const service = {
      overview: vi.fn(() => of(overview)),
      precheck: vi.fn(() => of({ score: 60, passed: false, findings: [] })),
    };
    TestBed.configureTestingModule({
      imports: [DeliverabilityDashboardComponent],
      providers: [...pageProviders({}), { provide: DeliverabilityService, useValue: service }],
    });
    Object.assign(TestBed.inject(LangService), { isRtl: () => false });
    const fixture = TestBed.createComponent(DeliverabilityDashboardComponent);
    fixture.detectChanges();
    return { fixture, service, el: fixture.nativeElement as HTMLElement };
  }

  // regression: ten boxes, each saying that nothing was recorded.
  it('says once that nothing was sent, and leaves the empty parts out', () => {
    const { el } = render(EMPTY);
    expect(el.querySelector('[data-testid="dd-nothing"]')).not.toBeNull();
    expect(el.querySelectorAll('table, attome-dashboard-chart').length).toBe(0);
  });

  it('shows the parts that have figures, a campaign by its name', () => {
    const { el } = render({
      ...EMPTY,
      providers: [row('2026-10-01', 'gmail.com', 100, 4)],
      sends: [{ send_ref: 'c1', sent: 100, delivered: 96, bounced: 4, complaints: 0, opened: 10, clicked: 2 }],
    });
    expect(el.querySelectorAll('attome-dashboard-chart').length).toBe(3);
    const sends = el.querySelector('[data-testid="dd-sends"] tbody tr');
    expect(sends?.textContent).toContain('name of c1');
    expect(sends?.querySelector('.dd-over')?.textContent).toContain('4');
    expect(el.querySelector('[data-testid="dd-blocklist"]')).toBeNull();
  });

  it('checks a message in its own tab', () => {
    const { fixture, el, service } = render(EMPTY);
    el.querySelector<HTMLButtonElement>('[data-testid="dd-tab-check"]')!.click();
    fixture.detectChanges();
    const html = el.querySelector<HTMLTextAreaElement>('[data-testid="dd-html"]')!;
    html.value = '<p>Hello</p>';
    html.dispatchEvent(new Event('input'));
    el.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit'));
    fixture.detectChanges();
    expect(service.precheck).toHaveBeenCalledWith({ html: '<p>Hello</p>', text: null });
    expect(el.querySelector('[data-testid="dpc-score"]')?.textContent).toContain('60/100');
  });
});
