import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { NewRequestPickerComponent, kindFor } from './new-request-picker.component';

const OFFERS = [
  { id: 'o1', name: 'Laptop', category: 'it', description: 'A work laptop', default_priority: 'medium', fulfilment: 'ticket' },
  { id: 'o2', name: 'Badge', category: null, description: null, default_priority: 'low', fulfilment: 'task' },
];

describe('kindFor', () => {
  it('is what the service\'s category says, else a plain request', () => {
    expect(kindFor('it')).toBe('it_request');
    expect(kindFor('hr')).toBe('hr_request');
    expect(kindFor('procurement')).toBe('custom');
    expect(kindFor(null)).toBe('custom');
  });
});

describe('NewRequestPickerComponent', () => {
  function create(offers: unknown[] = OFFERS) {
    const api = {
      get: vi.fn((path: string, ..._: unknown[]) => of(path.includes('/search/knowledge') ? { items: [] } : offers)),
      post: vi.fn((..._: unknown[]) => of({ work_request_id: 'w1', status: 'new', portal_token: 'abc.def', reference: 'REQ-1' })),
    };
    TestBed.configureTestingModule({ imports: [NewRequestPickerComponent], providers: pageProviders(api, 'u1') });
    const fixture = TestBed.createComponent(NewRequestPickerComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, page: fixture.componentInstance, el, api, all: (id: string) => [...el.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)] };
  }

  it('asks for the words only once a service is chosen, by a click anywhere on its card', () => {
    const { fixture, all, page } = create();
    expect(all('request-title').length).toBe(0);
    all('request-service')[0].click();
    fixture.detectChanges();
    expect(page.chosen()).toBe('o1');
    expect(page.kind()).toBe('it_request');
    expect(all('request-title').length).toBe(1);
  });

  it('files the request and shows its code and the way to it', () => {
    const { fixture, all, page, api } = create();
    page.choose(page.offerings()![0]);
    page.onTitle('  A new laptop ');
    fixture.detectChanges();
    page.send();
    fixture.detectChanges();
    expect(api.post.mock.calls[0].slice(0, 2)).toEqual(['/api/v1/service-offering/o1/create-work-request', {
      title: 'A new laptop', description: null, request_type: 'it_request', requester_id: 'u1',
    }]);
    expect((all('tracking-code')[0] as HTMLInputElement).value).toBe('abc.def');
    expect(all('open-request')[0].getAttribute('href')).toBe('/xrm/entity/service_work_request/form?id=w1');
  });

  it('says so when no service is on offer', () => {
    expect(create([]).el.textContent).toContain('newRequest.none');
  });
});
