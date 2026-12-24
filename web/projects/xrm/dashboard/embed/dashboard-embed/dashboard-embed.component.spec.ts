import { Component, TemplateRef, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import type { EntityRecord } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import { DashboardService } from '@attome/xrm/dashboard/data';
import { pageProviders } from '../../../testing/page-providers';
import { DashboardEmbedComponent } from './dashboard-embed.component';

const dashboard = (id: string, name = `Dashboard ${id}`): EntityRecord =>
  ({ id, entity_id: 'attome_dashboard', data: { name }, created_at: '', updated_at: '', row_version: 0 });

/** `tagged` are the dashboards that carry a tag, by the tag's name. */
async function open(inputs: Record<string, unknown>, tagged: Record<string, EntityRecord[]> = {}, status = 0) {
  const names = Object.keys(tagged);
  const get = vi.fn((_path: string, query: { q: string }) => status ? throwError(() => ({ status })) : of({
    items: names.filter(name => name.startsWith(query.q.toLowerCase())).map(name => ({ id: `tag-${name}`, name })),
  }));
  const list = vi.fn((_entity: string, { filters }: { filters: { value: string }[] }) => of({
    data: tagged[filters[0].value.replace('tag-', '')] ?? [], meta: { total: 0, limit: 50, offset: 0 },
  }));
  const loadPublished = vi.fn((id: string) => of({
    state: 'published', versionId: 'v1', versionNumber: 1, parameters: [],
    tree: { dashboard: dashboard(id), pages: [], sections: [], widgetsBySection: new Map() },
  }));
  TestBed.configureTestingModule({
    imports: [DashboardEmbedComponent],
    providers: [
      ...pageProviders({ get }),
      { provide: EntityService, useValue: { list, getSchema: () => of({ fields: [], allowed_actions: [] }) } },
      { provide: DashboardService, useValue: { loadPublished, pageData: () => of({ page_id: '', definition_source: 'published', widgets: [] }) } },
    ],
  });
  await TestBed.compileComponents();
  const fixture = TestBed.createComponent(DashboardEmbedComponent);
  for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  return { fixture, host, embed: fixture.componentInstance, get, list, loadPublished, mark: (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`) };
}

describe('DashboardEmbedComponent', () => {
  it('shows the dashboard it is told, and looks for no other', async () => {
    const { fixture, host, embed, get, loadPublished, mark } = await open({ dashboardId: 'd1' });

    expect(embed.selectedId()).toBe('d1');
    expect(get).not.toHaveBeenCalled();
    expect(mark('dashboard-picker')).toBeNull();
    // AA14-T6: the viewer is loaded on demand.
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(host.querySelector('attome-dashboard-viewer')).not.toBeNull();
    }, 15_000);
    expect(loadPublished).toHaveBeenCalledWith('d1');
  }, 20_000);

  // regression: it looked in tables nobody fills, so a tag had no effect on the home page.
  it('finds the dashboards that carry a tag, by exactly that name', async () => {
    const { embed, list } = await open({ tags: ['general'] }, { 'general-old': [dashboard('d9')], general: [dashboard('d1')] });

    expect(embed.selectedId()).toBe('d1');
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith('attome_dashboard', { filters: [{ field: 'id', op: 'tagged', value: 'tag-general' }], limit: 50 });
  });

  it('lets a person choose among several, each once', async () => {
    const { fixture, embed, mark } = await open({ tags: ['sales', 'service'] }, { sales: [dashboard('d1'), dashboard('d2')], service: [dashboard('d2')] });
    const menu = mark('dashboard-picker') as HTMLSelectElement;
    expect([...menu.options].map(option => option.textContent?.trim())).toEqual(['Dashboard d1', 'Dashboard d2']);

    menu.value = 'd2';
    menu.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(embed.selectedId()).toBe('d2');
  });

  it('leads to the dashboards when there is none', async () => {
    const { mark, embed } = await open({ tags: ['general'] });

    expect(embed.error()).toBeNull();
    expect(mark('no-dashboard')?.querySelector('a')?.getAttribute('href')).toBe('/xrm/entity/attome_dashboard/list');
  });

  // negative: who may see no dashboard is told there is none, not that something broke.
  it('takes a refusal for none, and says when something went wrong', async () => {
    expect((await open({ tags: ['general'] }, {}, 403)).embed.emptyState()).toBe(true);
    TestBed.resetTestingModule();
    const { embed, host } = await open({ tags: ['general'] }, {}, 503);
    expect(embed.emptyState()).toBe(false);
    expect(host.textContent).toContain('words for the error');
  });

  it('shows what the page around it wants shown instead', async () => {
    @Component({ selector: 'xrm-own-empty', standalone: true, template: '<ng-template #own><p id="own">Welcome</p></ng-template>' })
    class OwnComponent { readonly own = viewChild.required<TemplateRef<unknown>>('own'); }
    const { fixture, host, mark } = await open({ tags: ['general'] });
    const other = TestBed.createComponent(OwnComponent);
    other.detectChanges();
    fixture.componentRef.setInput('emptyTemplate', other.componentInstance.own());
    fixture.detectChanges();

    expect(host.querySelector('#own')?.textContent).toBe('Welcome');
    expect(mark('no-dashboard')).toBeNull();
  });
});
