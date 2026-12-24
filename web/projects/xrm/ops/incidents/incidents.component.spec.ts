import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AccessService } from '@attome/xrm/core/access/data';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { type Incident, IncidentsComponent, canPublish, nextStage, partNames, visibleIncidents } from './incidents.component';

const INCIDENT: Incident = {
  id: 'i1', title_en: 'Search is slow', title_ar: 'البحث بطيء', audience: 'internal', state: 'investigating', components: ['search'], impact: 'partial',
  started_at: '2026-10-28T08:00:00Z', resolved_at: null, published_at: '2026-10-28T08:01:00Z', auto_created: false, row_version: 2,
};
const DRAFT: Incident = { ...INCIDENT, id: 'i2', title_en: 'Email is down', state: 'draft', components: [], published_at: null, auto_created: true };
const OVER: Incident = { ...INCIDENT, id: 'i3', title_en: 'It was slow', state: 'resolved', resolved_at: '2026-10-28T09:00:00Z' };
const UPDATE = {
  id: 'u1', incident_id: 'i1', stage: 'investigating', body_en: 'Looking into it', body_ar: 'نتحقق', corrects_update_id: null, published_at: '2026-10-28T08:01:00Z',
};
const PARTS = [{ key: 'search', name_en: 'Search', name_ar: 'البحث' }, { key: 'email', name_en: 'Email', name_ar: 'البريد الإلكتروني' }];

describe('IncidentsComponent (AB11-T9)', () => {
  async function open(id?: string, mayPublish = true) {
    const all = [INCIDENT, DRAFT, OVER];
    const get = vi.fn((url: string) => url === '/api/v1/ops/status'
      ? of({ components: PARTS })
      : of({ ...all.find(one => url.endsWith(`/${one.id}`)), updates: url.endsWith('/i2') ? [] : [UPDATE] }));
    const post = vi.fn((_url: string, _body: unknown) => of({ ...DRAFT, id: 'i9' }));
    const patch = vi.fn((_url: string, _body: unknown, _version?: number) => of(DRAFT));
    TestBed.configureTestingModule({
      imports: [IncidentsComponent],
      providers: [
        ...pageProviders({ get, post, patch, getAllPages: () => of(all) }),
        { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: () => mayPublish } },
      ],
    });
    const go = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(IncidentsComponent);
    fixture.componentRef.setInput('id', id);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    await settle();
    const page = fixture.nativeElement as HTMLElement;
    const at = <T extends HTMLElement>(name: string) => page.querySelector<T>(`[data-testid="${name}"]`);
    const rows = () => [...page.querySelectorAll('[data-testid="oi-list"] tbody tr')].map(row => row.textContent ?? '');
    const click = async (target: string) => { page.querySelector<HTMLElement>(target)?.click(); await settle(); };
    const write = async (name: string, value: string, event = 'input') => {
      const field = at<HTMLInputElement>(name);
      if (field) field.value = value;
      field?.dispatchEvent(new Event(event));
      await settle();
    };
    const send = async (form: string) => { page.querySelector(`#${form}`)?.dispatchEvent(new Event('submit', { cancelable: true })); await settle(); };
    return { page, at, rows, click, write, send, get, post, patch, go };
  }

  it('lists what is open, with the parts it touches, and what is over on request', async () => {
    const { rows, click } = await open();
    expect(rows()).toHaveLength(2);
    expect(rows().find(row => row.includes('Search is slow'))).toMatch(/Search.*ops\.status\.impact\.partial/);
    expect(rows().find(row => row.includes('Email is down'))).toContain('ops.status.automatic');
    await click('[data-testid="oi-resolved"]');
    expect(rows()).toHaveLength(3);
  });

  it('opens a draft with the parts and the people it is meant for, and shows it', async () => {
    const { click, write, send, post, go } = await open();
    await click('[data-testid="oi-new"]');
    await write('oi-title-en', ' Email is late ');
    await write('oi-audience', 'public', 'change');
    await click('[data-part="email"]');
    await send('incident-form');
    expect(post).toHaveBeenCalledWith('/api/v1/ops/incidents', {
      title_en: 'Email is late', title_ar: null, impact: 'degraded', audience: 'public', components: ['email'],
    });
    expect(go).toHaveBeenLastCalledWith(['/xrm/ops/incidents'], { queryParams: { id: 'i9' } });
  });

  it('changes a draft with the version that was read', async () => {
    const { click, write, send, patch } = await open('i2');
    await click('[data-testid="oi-change"]');
    await write('oi-impact', 'major', 'change');
    await send('incident-form');
    expect(patch).toHaveBeenCalledWith('/api/v1/ops/incidents/i2', expect.objectContaining({ title_en: 'Email is down', impact: 'major' }), 2);
  });

  it('publishes an update only in both languages, with the next step proposed', async () => {
    const { at, write, send, post } = await open('i1');
    expect(at<HTMLSelectElement>('oi-stage')?.value).toBe('identified');
    await write('oi-body-en', 'Found it');
    await send('update-form');
    expect(post).not.toHaveBeenCalled();
    await write('oi-body-ar', 'وجدنا السبب');
    await send('update-form');
    expect(post).toHaveBeenCalledWith('/api/v1/ops/incidents/i1/updates', { stage: 'identified', body_en: 'Found it', body_ar: 'وجدنا السبب', corrects_update_id: null });
  });

  it('corrects an update with a new one that names it, also once it is over', async () => {
    const { page, at, click, write, send, post } = await open('i3');
    expect(at('oi-editor')).toBeNull();
    await click('[data-correct="u1"]');
    expect(page.querySelector('[data-testid="oi-stage"]')).toBeNull();
    await write('oi-body-en', 'Corrected: search only');
    await send('update-form');
    expect(post).toHaveBeenCalledWith('/api/v1/ops/incidents/i3/updates', { stage: 'note', body_en: 'Corrected: search only', body_ar: 'نتحقق', corrects_update_id: 'u1' });
  });

  it('lets everybody else read, but not publish', async () => {
    const { page, at } = await open('i1', false);
    expect(page.querySelector('[data-update="u1"]')?.textContent).toContain('Looking into it');
    for (const id of ['oi-editor', 'oi-publish']) expect(at(id)).toBeNull();
    expect(page.querySelector('[data-correct]')).toBeNull();
  });

  it('knows its small rules', () => {
    expect(canPublish({ stage: 'note', body_en: 'Fixed', body_ar: ' ', corrects_update_id: null })).toBe(false);
    expect(visibleIncidents([INCIDENT, OVER], false).map(one => one.id)).toEqual(['i1']);
    expect(['draft', 'investigating', 'identified', 'monitoring', 'resolved'].map(nextStage)).toEqual(['investigating', 'identified', 'monitoring', 'resolved', 'resolved']);
    expect(partNames(['email', 'gone'], PARTS, true)).toEqual(['البريد الإلكتروني', 'gone']);
  });
});
