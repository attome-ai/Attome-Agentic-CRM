import { TestBed } from '@angular/core/testing';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { apiErrorOf } from '@attome/base';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { OfferedService, RequestStatus, ServicePortalComponent } from './service-portal.component';

const SERVICES: OfferedService[] = [
  { id: 's1', name: 'Repair visit', category: 'Field work', description: 'We come to you.', takes_requests: true },
  { id: 's2', name: 'Staff training', category: null, description: null, takes_requests: false },
];
const STATUS: RequestStatus = { title: 'The door does not close', status: 'converted', reference: 'REQ-0042', created_at: '2026-12-01T09:00:00Z' };
const refused = (status: number, error: string, message = '') => throwError(() => apiErrorOf(status, { error, message }, null));

describe('ServicePortalComponent (M70, D-423)', () => {
  async function open(url = '/portal', over: { services?: unknown; status?: unknown; answer?: unknown } = {}) {
    const get = vi.fn((path: string): unknown =>
      path.endsWith('/offerings') ? over.services ?? of(SERVICES)
        : path.endsWith('/status') ? over.status ?? of(STATUS)
          : refused(404, 'not_found'));
    const post = vi.fn((_path: string, _body: Record<string, unknown>): unknown => over.answer ?? of({ status_token: 'abc.def', reference: 'REQ-0043' }));
    TestBed.configureTestingModule({ providers: [
      ...pageProviders({ get, post }),
      provideRouter([{ path: 'portal', component: ServicePortalComponent }], withComponentInputBinding()),
    ] });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url, ServicePortalComponent);
    const settle = async () => {
      for (let i = 0; i < 3; i++) {
        await harness.fixture.whenStable();
        harness.detectChanges();
      }
    };
    await settle();
    const root = harness.routeNativeElement as HTMLElement;
    const at = <T extends HTMLElement>(id: string) => root.querySelector<T>(`[data-testid="${id}"]`);
    return {
      get, post, at, root, settle,
      press: async (id: string) => {
        at(id)?.click();
        await settle();
      },
      write: async (id: string, value: string) => {
        const field = at<HTMLInputElement>(id);
        if (!field) throw new Error(id);
        field.value = value;
        field.dispatchEvent(new Event('input'));
        await settle();
      },
    };
  }

  it('lists the services, and takes requests only where it may', async () => {
    const page = await open();
    expect(page.at('portal-services')?.textContent).toContain('Repair visit');
    expect(page.at('portal-services')?.textContent).toContain('Staff training');
    expect(page.root.querySelectorAll('[data-testid="portal-ask"]')).toHaveLength(1);
  });

  // regression: the page said nothing about how to ask for a service, though the server took requests.
  it('sends a request and gives the link that follows it', async () => {
    const page = await open();
    await page.press('portal-ask');
    await page.write('portal-title', ' The door does not close ');
    await page.write('portal-email', 'huda@example.com');
    await page.press('portal-send');
    expect(page.post).toHaveBeenCalledWith('/api/v1/service-portal/offerings/s1/requests', {
      title: 'The door does not close', description: null, name: null, email: 'huda@example.com', captcha_token: undefined,
    });
    expect(page.at('portal-sent')?.textContent).toContain('servicePortal.sentAs REQ-0043');
    expect(page.at<HTMLInputElement>('portal-link')?.value).toMatch(/\/portal#abc\.def$/);
    await page.press('portal-follow');
    expect(page.get).toHaveBeenCalledWith('/api/v1/service-portal/status', { token: 'abc.def' });
    expect(page.at('portal-status')?.textContent).toContain('REQ-0042');
  });

  it('keeps what was written when the request is refused, and says why', async () => {
    const page = await open('/portal', { answer: refused(429, 'too_many_requests') });
    await page.press('portal-ask');
    await page.write('portal-title', 'The door does not close');
    await page.press('portal-send');
    expect(page.at('portal-refused')?.textContent).toContain('servicePortal.busy');
    expect(page.at<HTMLInputElement>('portal-title')?.value).toBe('The door does not close');
  });

  it('shows how a request stands, from its code or the whole link', async () => {
    const page = await open('/portal#one.two');
    expect(page.get).toHaveBeenCalledWith('/api/v1/service-portal/status', { token: 'one.two' });
    expect(page.at('portal-status')?.textContent).toContain('servicePortal.is.converted');
    await page.press('portal-all');
    const box = page.at<HTMLInputElement>('portal-code');
    if (box) box.value = 'https://crm.example/portal#three.four ';
    await page.press('portal-open');
    expect(page.get).toHaveBeenCalledWith('/api/v1/service-portal/status', { token: 'three.four' });
  });

  it('tells a wrong code from a server that does not answer', async () => {
    expect((await open('/portal#wrong', { status: refused(404, 'not_found') })).at('portal-unknown')).not.toBeNull();
    TestBed.resetTestingModule();
    const page = await open('/portal#one.two', { status: refused(503, 'unavailable') });
    expect(page.at('portal-unknown')).toBeNull();
    expect(page.root.textContent).toContain('words for the error');
  });
});
