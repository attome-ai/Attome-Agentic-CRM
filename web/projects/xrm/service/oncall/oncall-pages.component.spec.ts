import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { OnCallPage, OncallPagesComponent } from './oncall-pages.component';

const PAGES: OnCallPage[] = [
  { id: 'p1', ticket_id: 't1', subject: 'Major incident: payments down', paged_at: '2026-11-01T10:00:00Z', acknowledged_at: null },
  { id: 'p0', ticket_id: 't0', subject: 'Major incident: mail delayed', paged_at: '2026-10-30T10:00:00Z', acknowledged_at: '2026-10-30T10:05:00Z' },
];

describe('OncallPagesComponent (H7-T2)', () => {
  function create(pages: OnCallPage[]) {
    const get = vi.fn((..._: unknown[]) => of({ items: pages }));
    const post = vi.fn((..._: unknown[]) => of({ ...PAGES[0], acknowledged_at: '2026-11-01T10:02:00Z' }));
    TestBed.configureTestingModule({ imports: [OncallPagesComponent], providers: pageProviders({ get, post }) });
    const fixture = TestBed.createComponent(OncallPagesComponent);
    fixture.componentRef.setInput('focus', 'p1');
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement, post };
  }

  it('answers an open alert from the list and marks the one that was opened', () => {
    const { fixture, el, post } = create(PAGES);
    const items = el.querySelectorAll('[data-testid="op-list"] li');
    expect(items.length).toBe(2);
    expect(items[0].getAttribute('aria-current')).toBe('true');
    items[0].querySelector('button')?.click();
    fixture.detectChanges();
    expect(post.mock.calls[0].slice(0, 2)).toEqual(['/api/v1/service/oncall/pages/p1/acknowledge', {}]);
    expect(el.querySelectorAll('[data-testid="op-list"] button').length).toBe(0);
  });

  it('takes no room without an alert', () => {
    expect(create([]).el.textContent?.trim()).toBe('');
  });
});
