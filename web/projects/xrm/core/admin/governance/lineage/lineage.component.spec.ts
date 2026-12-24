import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AccessService } from '@attome/xrm/core/access/data';
import { MenuService } from '@attome/xrm/core/admin/data';
import { Subject, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { LineageComponent } from './lineage.component';

const contact = { kind: 'entity', ref: 'contact', name: 'Contact' };
const node = (key: string, label: string, depth: number, more: object = {}) => ({ key, label, depth, part_of: null, personal: false, ...more });
const GRAPH = {
  nodes: [node('entity:contact.email', 'Email', 0, { part_of: contact }), node('view:v-1', 'Active contacts', 1, { part_of: contact }), node('system:s-1', '', 1), node('report:r-1', 'Reach', 2)],
  edges: [
    { from: 'view:v-1', to: 'entity:contact.email', edge_kind: 'reads', confidence: 'parsed' }, { from: 'system:s-1', to: 'entity:contact.email', edge_kind: 'writes', confidence: 'hand' },
    { from: 'report:r-1', to: 'view:v-1', edge_kind: 'reads', confidence: 'parsed' },
  ],
  hidden: 2, truncated: false,
};
const EMPTY = { nodes: [node('entity:contact.email', 'Email', 0, { part_of: contact })], edges: [], hidden: 0, truncated: false };
const WALK = '/api/v1/lineage/entity/contact.email';
type Inputs = Partial<Record<'node' | 'direction' | 'steps' | 'on' | 'view' | 'tab' | 'from' | 'to' | 'list', string>>;

describe('LineageComponent (L5-T7)', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T09:00:00Z') }); });
  afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

  async function open(inputs: Inputs = {}, { answers = {} as Record<string, unknown>, rights = ['admin.compliance'], offers = true } = {}) {
    const api = { get: vi.fn((path: string, _query?: unknown) => (answers[path] ?? of(path === WALK ? GRAPH : { items: [], total: 0, fields: [], relationships: [] })) as object) };
    TestBed.configureTestingModule({
      providers: [
        ...pageProviders(api), { provide: MenuService, useValue: { offers: () => offers } },
        { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: (key: string) => rights.includes(key) } },
      ],
    });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(LineageComponent);
    const page: HTMLElement = fixture.nativeElement;
    document.body.append(page);
    const settle = async (): Promise<void> => { for (let turn = 0; turn < 3; turn++) { await fixture.whenStable(); fixture.detectChanges(); } };
    const give = async (all: Inputs): Promise<void> => { for (const [key, value] of Object.entries(all)) fixture.componentRef.setInput(key, value); await settle(); };
    await give(inputs);
    const text = (selector: string) => (page.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const rows = (table: string) => [...page.querySelectorAll(`[data-testid="${table}"] tbody tr`)].map(row => (row.textContent ?? '').replace(/\s+/g, ' ').trim());
    const click = async (selector: string): Promise<void> => { page.querySelector<HTMLElement>(selector)!.click(); await settle(); };
    const asked = () => navigate.mock.lastCall?.[1]?.queryParams;
    return { api, page, navigate, give, settle, text, rows, click, asked };
  }

  it('asks what to look at first', async () => {
    const { api, text } = await open();
    expect(text('base-message')).toContain('lineage.choose');
    expect(api.get.mock.calls.filter(([path]) => path.startsWith('/api/v1/lineage'))).toEqual([]);
  });

  it('finds the thing by its name', async () => {
    const asset = (more: object) => ({ id: 'a', parent_ref: null, name_ar: null, description_status: 'missing', node: null, ...more });
    const items = [asset({ kind: 'attribute', ref: 'contact.email', parent_ref: 'contact', name_en: 'Email', node: 'entity:contact.email' }), asset({ kind: 'agent_tool', ref: 'email.send', name_en: 'email.send' })];
    const { api, page, settle, asked } = await open({}, { answers: { '/api/v1/catalog/assets': of({ items, total: 2 }) } });
    // The pause after typing is measured by the clock.
    vi.useRealTimers();
    const field = page.querySelector<HTMLInputElement>('[data-testid="lineage-start"]')!;
    field.value = 'mail';
    field.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith('/api/v1/catalog/assets', expect.objectContaining({ q: 'mail', page_size: 20 })));
    await settle();
    // An action of the assistant has no place in the lineage.
    expect(page.querySelectorAll('[role="option"]')).toHaveLength(1);
    expect(page.querySelector('[role="option"]')?.textContent).toContain('dataCatalog.kind.attribute · contact');
    page.querySelector<HTMLElement>('[role="option"]')!.click();
    expect(asked()).toEqual({ node: 'entity:contact.email' });
  });

  it('lists what uses it, with names instead of codes, and goes on from there', async () => {
    const { api, page, text, rows, click, asked } = await open({ node: 'entity:contact.email' });
    expect(api.get).toHaveBeenCalledWith(WALK, { direction: 'down', depth: 3, at: null, locale: 'en-GB' });
    expect(text('[data-heading]')).toBe('lineage.whatUses lineage.of Email Contact');
    const [view, system, report] = rows('lineage');
    for (const part of ['Active contacts', 'Contact', 'Email', 'lineage.use.reads', 'lineage.directly']) expect(view).toContain(part);
    expect(system).toContain('lineage.gone');
    expect(system).toContain('lineage.use.writes');
    expect(report).toContain('lineage.through Active contacts');
    expect(text('[data-hidden]')).toBe('lineage.hidden 2 2');
    // No link to the report: this person may not read reports.
    expect([...page.querySelectorAll('[data-testid="lineage"] tbody a')].map(link => link.getAttribute('href'))).toEqual(['/xrm/admin/views/v-1']);
    await click('[data-follow="view:v-1"]');
    expect(asked()).toEqual({ node: 'view:v-1' });
  });

  it('looks the other way, further, and at another day', async () => {
    const { api, page, click, asked } = await open({ node: 'entity:contact.email', direction: 'up', steps: '10', on: '2026-12-01' });
    // The end of that day.
    expect(api.get).toHaveBeenCalledWith(WALK, { direction: 'up', depth: 10, at: '2026-12-02T00:00:00.000Z', locale: 'en-GB' });
    await click('[data-direction="down"]');
    expect(asked()).toEqual({ direction: null });
    const steps = page.querySelector<HTMLSelectElement>('[data-steps]')!;
    steps.value = '1';
    steps.dispatchEvent(new Event('change'));
    expect(asked()).toEqual({ steps: '1' });
  });

  it('shows the same as a picture', async () => {
    const { page, click, asked } = await open({ node: 'entity:contact.email', view: 'picture' });
    expect(page.querySelector('[data-testid="lineage"]')).toBeNull();
    expect([...page.querySelectorAll('[data-card]')].map(card => card.getAttribute('data-card')).sort()).toEqual(['report:r-1', 'start', 'system:s-1', 'view:v-1']);
    expect(page.querySelectorAll('path.line')).toHaveLength(3);
    await click('[data-card="view:v-1"]');
    expect(asked()).toEqual({ node: 'view:v-1' });
    await click('[data-view="list"]');
    expect(asked()).toEqual({ view: null });
  });

  it('never shows the answer for one thing under the name of another', async () => {
    const { page, give, rows } = await open({ node: 'entity:contact.email' }, { answers: { '/api/v1/lineage/view/v-1': new Subject() } });
    expect(rows('lineage')).toHaveLength(3);
    await give({ node: 'view:v-1' });
    expect(rows('lineage')).toEqual([]);
    expect(page.querySelector('[data-testid="message-loading"]')).not.toBeNull();
  });

  it('tells nothing from nothing visible', async () => {
    const { text } = await open({ node: 'entity:contact.email' }, { answers: { [WALK]: of(EMPTY) } });
    expect(text('base-data-table')).toContain('lineage.none.down');
    TestBed.resetTestingModule();
    const partly = await open({ node: 'entity:contact.email' }, { answers: { [WALK]: of({ ...EMPTY, hidden: 1 }) } });
    expect(partly.text('base-data-table')).toContain('lineage.noneVisible');
    TestBed.resetTestingModule();
    const failed = await open({ node: 'entity:contact.email' }, { answers: { [WALK]: throwError(() => ({ kind: 'unknown', message: 'x' })) } });
    expect(failed.text('base-data-table')).toContain('words for the error');
  });

  it('keeps changes and tidying for the compliance area', async () => {
    const { api, page } = await open({ tab: 'cleanup' }, { rights: ['metadata.read'] });
    expect(page.querySelector('[role="tablist"]')).toBeNull();
    expect(page.querySelector('xrm-lineage-uses')).not.toBeNull();
    expect(api.get).not.toHaveBeenCalledWith('/api/v1/lineage/cleanup', expect.anything());
  });

  it('shows what changed between two days', async () => {
    const changes = [
      { from: 'view:v-1', to: 'entity:contact.email', edge_kind: 'reads', confidence: 'parsed', added: true, at: '2026-12-20T08:00:00Z' },
      { from: 'view:v-1', to: 'entity:contact.fax', edge_kind: 'reads', confidence: 'parsed', added: false, at: '2026-12-20T08:00:00Z' },
    ];
    const nodes = [node('view:v-1', 'Active contacts', 0, { part_of: contact }), node('entity:contact.email', 'Email', 0, { part_of: contact }), node('entity:contact.fax', '', 0)];
    const { api, page, rows, asked } = await open({ tab: 'changes', from: '2026-12-01' }, { answers: { '/api/v1/lineage/compare': of({ changes, nodes, truncated: false }) } });
    expect(api.get).toHaveBeenCalledWith('/api/v1/lineage/compare', { since: '2026-12-01T00:00:00.000Z', until: '2026-12-25T00:00:00.000Z', locale: 'en-GB' });
    const [began, stopped] = rows('lineage-changes');
    expect(began).toContain('lineage.began');
    expect(began).toContain('Email');
    expect(stopped).toContain('lineage.stopped');
    // A field that is gone is named after its code.
    expect(stopped).toContain('Fax');
    const to = page.querySelector<HTMLInputElement>('[data-to]')!;
    to.value = '2026-12-10';
    to.dispatchEvent(new Event('change'));
    expect(asked()).toEqual({ to: '2026-12-10' });
  });

  it('lists what needs tidying, one kind at a time', async () => {
    const cleanup = {
      dangling: [], cycles: [['metric:m-1', 'metric:m-2']], unused_attributes: [{ entity: 'contact', attribute: 'fax', entity_name: 'Contact', attribute_name: 'Fax' }],
      nodes: [node('metric:m-1', 'Reach', 0), node('metric:m-2', 'Growth', 0)], truncated: false,
    };
    const { page, text, rows, give, click, asked } = await open({ tab: 'cleanup' }, { answers: { '/api/v1/lineage/cleanup': of(cleanup) } });
    // The first list with something in it.
    expect(page.querySelector('[data-list="loops"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(text('[data-list="gone"]')).toBe('lineage.tidy.gone 0');
    expect(rows('lineage-loops')).toEqual(['Reach Growth Reach']);
    await click('[data-list="unused"]');
    expect(asked()).toEqual({ list: 'unused' });
    await give({ list: 'unused' });
    expect(rows('lineage-unused')).toEqual(['FaxContact']);
    expect(page.querySelector('[data-testid="lineage-unused"] a')?.getAttribute('href')).toBe('/xrm/admin/data-model?type=contact');
  });

  it('says when all is tidy', async () => {
    const { text } = await open({ tab: 'cleanup' }, { answers: { '/api/v1/lineage/cleanup': of({ dangling: [], cycles: [], unused_attributes: [], nodes: [], truncated: false }) } });
    expect(text('xrm-lineage-cleanup')).toContain('lineage.clean');
  });
});
