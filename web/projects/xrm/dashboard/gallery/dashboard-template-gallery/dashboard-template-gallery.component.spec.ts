import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { Observable, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import type { EntityRecord } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import { DashboardService } from '@attome/xrm/dashboard/data';
import { pageProviders } from '../../../testing/page-providers';
import { DashboardTemplateGalleryComponent } from './dashboard-template-gallery.component';

const template = (id: string, name: string, description = ''): EntityRecord =>
  ({ id, entity_id: 'attome_dashboard', data: { name, description, is_template: true }, created_at: '', updated_at: '', row_version: 0 });

function setup(templates: EntityRecord[] = [], copy: () => Observable<{ id: string }> = () => of({ id: 'd9' })) {
  const list = vi.fn(() => of({ data: templates, meta: { total: templates.length, limit: 50, offset: 0 } }));
  const clone = vi.fn(copy);
  TestBed.configureTestingModule({
    imports: [DashboardTemplateGalleryComponent],
    providers: [...pageProviders({}), { provide: EntityService, useValue: { list } }, { provide: DashboardService, useValue: { clone } }],
  });
  const go = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  const fixture = TestBed.createComponent(DashboardTemplateGalleryComponent);
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  return { fixture, host, list, clone, go, use: () => { host.querySelector<HTMLElement>('[data-testid="use-template"]')!.click(); fixture.detectChanges(); } };
}

describe('DashboardTemplateGalleryComponent', () => {
  it('shows the dashboards somebody marked as a template', () => {
    const { host, list } = setup([template('t1', 'Sales overview', 'Deals by stage and month.'), template('t2', 'Support health')]);

    expect(list).toHaveBeenCalledWith('attome_dashboard', { filters: [{ field: 'is_template', op: 'eq', value: 'true' }] });
    expect([...host.querySelectorAll('[data-testid="dashboard-templates"] h2')].map(h2 => h2.textContent?.trim())).toEqual(['Sales overview', 'Support health']);
    expect(host.textContent).toContain('Deals by stage and month.');
  });

  it('makes a copy, and opens it', () => {
    const { clone, go, use } = setup([template('t1', 'Sales overview')]);
    use();

    expect(clone).toHaveBeenCalledWith('t1');
    expect(go).toHaveBeenCalledWith(['/xrm', 'entity', 'attome_dashboard', 'form'], { queryParams: { id: 'd9' } });
  });

  it('says why no copy could be made, and keeps the templates', () => {
    const { host, go, use } = setup([template('t1', 'Sales overview')], () => throwError(() => ({ status: 403 })));
    use();

    expect(host.querySelector('[role="alert"]')?.textContent).toContain('words for the error');
    expect(host.querySelectorAll('[data-testid="use-template"]')).toHaveLength(1);
    expect(go).not.toHaveBeenCalled();
  });

  it('leads to the dashboards when there is no template', () => {
    expect(setup().host.querySelector('base-message a')?.getAttribute('href')).toBe('/xrm/entity/attome_dashboard/list');
  });
});
