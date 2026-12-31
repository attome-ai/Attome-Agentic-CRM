import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { LangService, apiErrorOf } from '@attome/base';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { replyOf } from './portal-pages.component';
import { navigation } from './portal-shell.component';
import { PORTAL_SITE_ROUTES } from './public-api';

const refused = (status: number, error: string, message = error) => throwError(() => apiErrorOf(status, { error, message }, null));

const PAGES = {
  items: [
    { name: 'portal-cases', page_type: 'portal', title_en: 'My cases', title_ar: 'حالاتي' },
    { name: 'portal-case', page_type: 'record', title_en: 'Case', title_ar: 'الحالة' },
    { name: 'portal-home', page_type: 'portal', title_en: 'Home', title_ar: 'الرئيسية' },
  ],
  total: 3, page: 1, page_size: 100,
};

const HOME = { id: 'p0', name: 'portal-home', entity_name: null, doc: { page_type: 'portal', title_en: 'Welcome back', root: { id: 'main', type: 'container', children: [] } } };
const CASE_PAGE = {
  id: 'p1', name: 'portal-case', entity_name: 'service_ticket',
  doc: {
    page_type: 'record', title_en: 'Case',
    root: {
      id: 'main', type: 'container', props: { reply: { entity: 'case_message', lookup: 'case_ref', body: 'body' } },
      children: [
        { id: 'facts', type: 'form', props: { fields: ['title', 'status'] } },
        { id: 'messages', type: 'timeline', binding: { entity: 'case_message', related_by: 'case_ref' } },
      ],
    },
  },
};
const field = (name: string, field_type = 'text', more = {}) =>
  ({ name, label: null, field_type, required: false, readable: true, writable: false, filterable: false, lookup_entity: null, options: null, ...more });
const TICKET = { entity: 'service_ticket', label: 'Case', primary_name: 'title', can_create: false, fields: [field('title'), field('status', 'choice', { options: { choices: ['open'], option_labels: { open: 'Open' } } })] };
const MESSAGE = { entity: 'case_message', label: 'Message', primary_name: null, can_create: true, fields: [field('body', 'text', { writable: true }), field('case_ref', 'lookup', { writable: true, lookup_entity: 'service_ticket' })] };

const ABOUT = { name: 'about', page_type: 'app', title_en: 'About us', title_ar: 'من نحن' };

/** A portal in a given state, as its API answers it; `open` are the pages a guest finds. */
function portal(state: { me?: () => unknown; accepted?: boolean; open?: object[]; places?: object[] } = {}) {
  let accepted = state.accepted ?? true;
  const person = { id: 'u1', name: 'Sara', email: 'sara@acme.test', username: null, row_version: 1, profile: {} };
  const get = vi.fn((path: string, _query?: Record<string, string>): unknown => {
    const at = path.replace('/acme/api/v1/', '');
    if (at === 'me') return state.me?.() ?? of(person);
    if (at === 'me/consent') return of({ terms_version: '3', privacy_version: null, accepted });
    if (at === 'pages') return of({ ...PAGES, items: state.open ?? [...PAGES.items, ...(state.places ?? [])] });
    if (at === 'pages/about') return of({ ...HOME, name: 'about', doc: { ...HOME.doc, title_en: 'About us', root: { id: 'main', type: 'container', children: [
      { id: 'said', type: 'text', props: { text_en: 'Since 1998' } }, { id: 'cases', type: 'list', props: { title_en: 'Cases' }, binding: { entity: 'service_ticket' } },
    ] } } });
    if (at === 'auth/oidc/providers') return of({ items: [], total: 0, page: 1, page_size: 1 });
    if (state.open) return refused(401, 'unauthorized');
    if (at === 'pages/portal-home') return of(HOME);
    if (at === 'pages/portal-case') return of(CASE_PAGE);
    if (at === 'metadata/service_ticket') return of(TICKET);
    if (at === 'metadata/case_message') return of(MESSAGE);
    if (at === 'records/service_ticket/t1') return of({ id: 't1', row_version: 1, created_at: '2026-12-01T10:00:00Z', data: { title: 'Broken lamp', status: 'open' } });
    if (at === 'records/case_message') {
      return of({ items: [{ id: 'm1', row_version: 1, created_at: '2026-12-02T10:00:00Z', data: { body: 'Hello', case_ref: 't1' } }], total: 1, page: 1, page_size: 25 });
    }
    return refused(404, 'not_found');
  });
  const post = vi.fn((path: string, _body?: unknown): unknown => {
    if (path.endsWith('/me/consent')) accepted = true;
    return of({ id: 'new' });
  });
  return { get, post };
}

async function open(url: string, api = portal()) {
  TestBed.configureTestingModule({
    providers: [...pageProviders(api), provideRouter([{ path: 'p', children: PORTAL_SITE_ROUTES }], withComponentInputBinding())],
  });
  const harness = await RouterTestingHarness.create(url);
  const settle = async () => {
    await harness.fixture.whenStable();
    harness.detectChanges();
  };
  await settle();
  await settle();
  return { ...api, harness, settle, root: harness.fixture.nativeElement as HTMLElement, address: () => TestBed.inject(Router).url };
}

describe('portal site (G12-T1)', () => {
  it('lists the navigable pages, home first, without record pages', () => {
    expect(navigation(PAGES.items).map(p => p.name)).toEqual(['portal-home', 'portal-cases']);
    // The portal's own shop shows, a page that only has its name does not.
    const shop = { name: 'shop', title_en: null, title_ar: null };
    expect(navigation([{ ...shop, page_type: 'app' }, ...PAGES.items, { ...shop, page_type: 'shop' }]).map(p => p.page_type)).toEqual(['portal', 'portal', 'shop']);
  });

  it('reads a reply target only when it is well formed', () => {
    expect(replyOf(CASE_PAGE.doc as never)).toEqual({ entity: 'case_message', lookup: 'case_ref', body: 'body' });
    expect(replyOf({ ...CASE_PAGE.doc, root: { id: 'm', type: 'container', props: { reply: { entity: 'x; drop' } } } } as never)).toBeNull();
    expect(replyOf(null)).toBeNull();
  });
});

describe('signing in with a provider (D-588)', () => {
  const settled = async (page: Awaited<ReturnType<typeof open>>) => {
    await page.settle();
    await page.settle();
  };
  const fill = (root: HTMLElement, id: string, value: string) => {
    const box = root.querySelector<HTMLInputElement>(`#${id}`);
    if (!box) throw new Error(id);
    box.value = value;
    box.dispatchEvent(new Event('input'));
  };
  function guest(answer: unknown = of({ user_id: 'u1' })) {
    const api = portal();
    const get = vi.fn((path: string, query?: Record<string, string>): unknown =>
      path.endsWith('/auth/oidc/providers')
        ? of({ items: [{ key: 'entra', display_name: 'Microsoft' }], total: 1, page: 1, page_size: 1 })
        : api.get(path, query));
    return { get, post: vi.fn((_path: string, _body?: unknown): unknown => answer) };
  }

  it('offers the providers of the portal', async () => {
    const { root } = await open('/p/acme/login', guest());
    const link = root.querySelector('[data-provider]');
    expect(link?.textContent).toContain('portalSite.signInWith Microsoft');
    expect(link?.getAttribute('href')).toBe('/acme/api/v1/auth/oidc/entra/start');
  });

  // regression: a provider sent people back to a sign-in page that said nothing.
  it('says that a provider failed', async () => {
    const { root } = await open('/p/acme/login?error=oidc', guest());
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('portalSite.providerFailed');
  });

  it('asks for the code of the second step', async () => {
    const page = await open('/p/acme/login?mfa=step-1', guest());
    expect(page.root.querySelector('#pl-password')).toBeNull();
    fill(page.root, 'pl-code', '١٢٣ ٤٥٦');
    await settled(page);
    page.root.querySelector<HTMLButtonElement>('[data-sign-in]')?.click();
    await settled(page);
    expect(page.post).toHaveBeenCalledWith('/acme/api/v1/auth/oidc/mfa', { pending: 'step-1', code: '123456' });
    expect(page.address()).toBe('/p/acme');
  });

  it('links an account by its password, and starts again after a wrong one', async () => {
    const page = await open('/p/acme/login?link=step-2', guest(refused(401, 'unauthorized')));
    fill(page.root, 'pl-password', 'not this one');
    await settled(page);
    page.root.querySelector<HTMLButtonElement>('[data-sign-in]')?.click();
    await settled(page);
    expect(page.post).toHaveBeenCalledWith('/acme/api/v1/auth/oidc/link', { pending: 'step-2', password: 'not this one', code: undefined });
    expect(page.root.querySelector('[role="alert"]')?.textContent).toContain('portalSite.stepFailed');
    expect(page.root.querySelector('#pl-login')).not.toBeNull();
  });
});

describe('PortalShellComponent (G12-T1)', () => {
  it('shows a signed-in person their pages and their name, through the portal API alone', async () => {
    const { root, get } = await open('/p/acme');
    expect([...root.querySelectorAll('[data-page]')].map(a => a.getAttribute('data-page'))).toEqual(['portal-home', 'portal-cases']);
    expect(root.querySelector('[data-page="portal-home"]')?.getAttribute('aria-current')).toBe('page');
    expect(root.querySelector('[data-testid="portal-person"]')?.textContent).toContain('Sara');
    expect(root.querySelector('[data-testid="page-runtime"]')?.textContent).toContain('Welcome back');
    expect(get.mock.calls.every(([path]) => path.startsWith('/acme/api/v1/'))).toBe(true);
  });

  it('sends a person with no session to the sign-in page, before the page asks for anything', async () => {
    const { address, get, root } = await open('/p/acme/portal-cases', portal({ me: () => refused(401, 'unauthorized'), open: [] }));
    expect(address()).toBe('/p/acme/login?returnUrl=%2Fp%2Facme%2Fportal-cases');
    expect(root.querySelector('[data-testid="portal-login"]')).not.toBeNull();
    expect(get.mock.calls.map(([path]) => path)).toEqual(['/acme/api/v1/me', '/acme/api/v1/pages', '/acme/api/v1/auth/oidc/providers']);
  });

  // regression: nobody could open a page published for everybody, such as a store's, without an account.
  it('opens a page for everybody without signing in, and leaves out the parts that need it', async () => {
    const { address, root, settle } = await open('/p/acme/about', portal({ me: () => refused(401, 'unauthorized'), open: [ABOUT] }));
    expect(address()).toBe('/p/acme/about');
    expect([...root.querySelectorAll('[data-page]')].map(a => a.getAttribute('data-page'))).toEqual(['about']);
    expect(root.querySelector('[data-node="said"]')?.textContent).toContain('Since 1998');
    expect(root.querySelector<HTMLElement>('[data-node="cases"]')?.hidden).toBe(true);
    expect(root.querySelector('[data-testid="portal-person"]')).toBeNull();
    root.querySelector<HTMLElement>('[data-to-sign-in]')!.click();
    await settle();
    expect(address()).toBe('/p/acme/login?returnUrl=%2Fp%2Facme%2Fabout');
  });

  it('asks a guest to sign in for any other page', async () => {
    const guest = () => portal({ me: () => refused(401, 'unauthorized'), open: [ABOUT] });
    expect((await open('/p/acme/portal-cases', guest())).address()).toBe('/p/acme/login?returnUrl=%2Fp%2Facme%2Fportal-cases');
    TestBed.resetTestingModule();
    expect((await open('/p/acme/profile', guest())).address()).toBe('/p/acme/login?returnUrl=%2Fp%2Facme%2Fprofile');
  });

  it('opens the shop and the community of the portal, each by its own name', async () => {
    const places = [{ name: 'shop', page_type: 'shop', title_en: null, title_ar: null }, { name: 'community', page_type: 'community', title_en: null, title_ar: null }];
    const { root, get, settle } = await open('/p/acme/shop', portal({ places }));
    await settle();
    expect([...root.querySelectorAll('[data-page]')].slice(-2).map(a => a.textContent)).toEqual(['shop.title', 'portalCommunity.title']);
    expect(root.querySelector('[data-testid="portal-store"]')).not.toBeNull();
    expect(get).toHaveBeenCalledWith('/acme/api/v1/shop/cart');
  });

  // regression: a portal that asks for a second step had no page to set it up on, only a refusal.
  it('sends a person who still needs a second step to setting it up', async () => {
    expect((await open('/p/acme', portal({ me: () => refused(403, 'forbidden') }))).address()).toBe('/p/acme/two-step');
  });

  it('asks for consent first, naming what there is to accept, then opens the portal', async () => {
    const { address, root, post, settle } = await open('/p/acme/portal-cases', portal({ accepted: false }));
    expect(address()).toBe('/p/acme/consent?returnUrl=%2Fp%2Facme%2Fportal-cases');
    expect(root.querySelector('[data-testid="portal-consent"]')?.textContent).toContain('portalSite.consentAskTerms 3');
    expect(root.querySelector('nav')).toBeNull();
    root.querySelector<HTMLElement>('[data-accept]')!.click();
    await settle();
    await settle();
    expect(post).toHaveBeenCalledWith('/acme/api/v1/me/consent', { terms_version: '3', privacy_version: null });
    expect(address()).toBe('/p/acme/portal-cases');
    expect(root.querySelectorAll('[data-page]')).toHaveLength(2);
  });

  it('says when there is no such portal, and offers another try when the server does not answer', async () => {
    expect((await open('/p/acme', portal({ me: () => refused(404, 'not_found') }))).root.querySelector('[data-testid="portal-missing"]')).not.toBeNull();
    TestBed.resetTestingModule();
    let down = true;
    const { root, settle } = await open('/p/acme', portal({ me: () => (down ? refused(503, 'unavailable') : undefined) }));
    expect(root.textContent).toContain('words for the error');
    down = false;
    root.querySelector<HTMLElement>('main button')!.click();
    await settle();
    await settle();
    expect(root.querySelectorAll('[data-page]')).toHaveLength(2);
  });

  it('signs out through the portal', async () => {
    const { root, post, address, settle } = await open('/p/acme');
    root.querySelector<HTMLElement>('[data-sign-out]')!.click();
    await settle();
    expect(post).toHaveBeenCalledWith('/acme/api/v1/auth/logout', {});
    expect(address()).toBe('/p/acme/login');
  });

  it('writes the page names in the reader’s language', async () => {
    const { root, settle } = await open('/p/acme');
    const lang = TestBed.inject(LangService) as unknown as { isRtl: () => boolean; current: { set(value: string): void } };
    lang.isRtl = () => true;
    lang.current.set('ar');
    await settle();
    expect(root.querySelector('[data-lang]')?.textContent).toBe('English');
  });
});

describe('PortalPageHostComponent (G12-T1)', () => {
  it('draws a record page from portal data and sends a reply that names the record', async () => {
    const { root, get, post, settle } = await open('/p/acme/portal-case/t1');
    expect(root.querySelector('[data-node="facts"]')?.textContent).toContain('Broken lamp');
    expect(root.querySelector('[data-node="messages"]')?.textContent).toContain('Hello');
    expect(get).toHaveBeenCalledWith('/acme/api/v1/records/case_message', expect.objectContaining({ case_ref: 't1' }));

    const asked = get.mock.calls.filter(([path]) => path.endsWith('/records/case_message')).length;
    const box = root.querySelector<HTMLTextAreaElement>('#pp-reply-text')!;
    box.value = 'Any news?';
    box.dispatchEvent(new Event('input'));
    await settle();
    root.querySelector<HTMLElement>('[data-send]')!.click();
    await settle();
    expect(post).toHaveBeenCalledWith('/acme/api/v1/records/case_message', { case_ref: 't1', body: 'Any news?' });
    // The new message shows: the page reads its records again.
    expect(get.mock.calls.filter(([path]) => path.endsWith('/records/case_message')).length).toBeGreaterThan(asked);
    expect(root.querySelector<HTMLTextAreaElement>('#pp-reply-text')!.value).toBe('');
    expect(root.querySelector('[data-testid="portal-reply"] [role="status"]')).not.toBeNull();
  });

  it('says when a portal has no such page', async () => {
    const { root } = await open('/p/acme/old-page');
    expect(root.querySelector('[data-testid="page-missing"]')?.textContent).toContain('portalSite.noPage');
  });

  it('follows a page’s own address to the portal the person is in', async () => {
    const { harness, address, settle } = await open('/p/acme');
    await harness.navigateByUrl('/p/-/portal-case/t1');
    await settle();
    expect(address()).toBe('/p/acme/portal-case/t1');
  });
});
