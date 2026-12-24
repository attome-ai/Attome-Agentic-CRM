import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { AuthService, apiErrorOf } from '@attome/base';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { ContentPageViewComponent } from './content-page-view.component';

const PAGE = {
  title: 'Templates', seo_title: null, seo_description: 'How templates work',
  blocks: [
    { id: 'b1', kind: 'heading', props: { text: 'Templates', level: 1 } },
    { id: 'b2', kind: 'alert', props: { message: 'Back up first.', variant: 'success' } },
    { id: 'b3', kind: 'columns', props: { columns: [{ blocks: [{ id: 'b4', kind: 'rich_text', props: { html: '<p>Left</p>' } }] }, { blocks: [] }] } },
    { id: 'b5', kind: 'data_table', props: { query_id: 'q1' } },
    { id: 'b6', kind: 'form', props: { entity: 'lead', fields: ['email'] } },
    { id: 'b7', kind: 'component', props: { component_key: 'newsletter-signup' } },
  ],
};
const refused = (status: number, error: string) => throwError(() => apiErrorOf(status, { error }, null));

describe('ContentPageViewComponent (D-367)', () => {
  async function open(answer: unknown, vote: unknown = of({ recorded: true }), signedIn = false) {
    const get = vi.fn((_path: string, _query?: unknown): unknown => answer);
    const post = vi.fn((_path: string, _body: unknown): unknown => vote);
    TestBed.configureTestingModule({ providers: [
      ...pageProviders({ get, post }),
      provideRouter([{ path: '**', component: ContentPageViewComponent }]),
      { provide: AuthService, useValue: { isLoggedIn: signal(signedIn), userId: signal(null) } },
    ] });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/guide/templates', ContentPageViewComponent);
    const settle = async () => {
      await harness.fixture.whenStable();
      harness.detectChanges();
    };
    await settle();
    const root = harness.routeNativeElement as HTMLElement;
    const at = (id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    return {
      get, post, root, at,
      press: async (id: string) => {
        at(id)?.click();
        await settle();
      },
    };
  }

  it('shows the page at the visited address', async () => {
    const { get, root } = await open(of(PAGE));
    expect(get).toHaveBeenCalledWith('/api/v1/content/view', { path: '/guide/templates' });
    expect(root.querySelector('h1')?.textContent).toBe('Templates');
    expect(root.querySelector('.notice')?.getAttribute('data-tone')).toBe('good');
    expect(root.querySelector('.columns .rich-text')?.textContent).toBe('Left');
  });

  // regression: a visitor read "Sign in to view this table" and "not available to visitors yet".
  it('leaves out what a visitor cannot use', async () => {
    const { get, root } = await open(of(PAGE));
    expect(root.querySelector('xrm-content-data')).toBeNull();
    expect(root.querySelector('xrm-content-form')).toBeNull();
    expect(root.textContent).not.toContain('webPage.notReady');
    expect(root.textContent).not.toContain('webPage.staffOnly');
    expect(get).toHaveBeenCalledTimes(1);
  });

  // regression: a server that did not answer was shown as "Page not found".
  it('tells an address without a page from a server that does not answer', async () => {
    const missing = await open(refused(404, 'not_found'));
    expect(missing.at('page-missing')?.querySelector('a')?.getAttribute('href')).toBe('/xrm/login');
    TestBed.resetTestingModule();
    const down = await open(refused(503, 'unavailable'));
    expect(down.at('page-missing')).toBeNull();
    expect(down.root.textContent).toContain('words for the error');
  });

  it('takes one vote, and another try only when it did not arrive', async () => {
    const lost = await open(of(PAGE), refused(429, 'too_many_requests'));
    await lost.press('page-useful');
    expect(lost.root.textContent).toContain('webPage.voteFailed');
    expect(lost.at('page-useful')).not.toBeNull();
    TestBed.resetTestingModule();
    const page = await open(of(PAGE));
    await page.press('page-useless');
    expect(page.post).toHaveBeenCalledWith('/api/v1/content/vote', { url_path: '/guide/templates', useful: false });
    expect(page.at('page-thanks')).not.toBeNull();
    expect(page.at('page-useful')).toBeNull();
  });
});
