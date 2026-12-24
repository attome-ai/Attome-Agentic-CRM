import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { ModelService } from '@attome/xrm/model';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { PageListComponent } from './page-list.component';

const row = (id: string, title: string, more: object) => ({ id, name: title, title, owner_layer: 'customer', version_no: 1, state: 'published', published: true, content_hash: 'h', app: '', changed_at: '2026-12-01T10:00:00Z', ...more });

describe('PageListComponent (T2-T3)', () => {
  let all: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    all = vi.fn(() => of([
      row('p1', 'Desk', { page_type: 'custom', state: 'draft' }),
      row('p2', 'Customer', { page_type: 'record', entity: 'account' }),
      row('p3', 'News', { page_type: 'portal', audience: 'public' }),
      row('p4', 'Plans', { page_type: 'custom', published: false, state: 'draft' }),
    ]));
    TestBed.configureTestingModule({ imports: [PageListComponent], providers: [...pageProviders({}), { provide: ModelService, useValue: { all } }] });
  });

  function render() {
    const fixture = TestBed.createComponent(PageListComponent);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    return { fixture, root, rows: () => [...root.querySelectorAll('[data-testid="pages"] tbody tr')].map(one => one.textContent?.replace(/\s+/g, ' ').trim() ?? '') };
  }

  it('says of each page what it is, which records it is about and whether people see it', () => {
    const { root, rows } = render();
    expect(rows()).toHaveLength(4);
    const [customer, desk, news, plans] = rows();
    expect(customer).toContain('Customer');
    expect(customer).toContain('pageDesigner.is.record');
    expect(customer).toContain('account');
    expect(desk).toContain('pageDesigner.list.waits');
    expect(news).not.toContain('pageDesigner.list.waits');
    expect(plans).not.toContain('pageDesigner.list.waits');
    expect(root.querySelector('a[href="/xrm/admin/pages/p1/design"]')).not.toBeNull();
  });

  it('starts one for what it is to be used for, and opens those that open by themselves', () => {
    const { root } = render();
    expect([...root.querySelectorAll('[data-use]')].map(one => one.getAttribute('href'))).toEqual(['custom', 'record', 'portal'].map(use => `/xrm/admin/pages/new/design?use=${use}`));
    expect([...root.querySelectorAll('a[href^="/xrm/pages/"]')].map(one => one.getAttribute('href'))).toEqual(['/xrm/pages/p1']);
  });

  it('says when they cannot be read, and tries again', () => {
    all.mockReturnValueOnce(throwError(() => apiErrorOf(500, { error: 'internal', message: 'x' }, null)));
    const { fixture, root, rows } = render();
    expect(root.textContent).toContain('words for the error');
    fixture.componentInstance.load();
    fixture.detectChanges();
    expect(rows()).toHaveLength(4);
  });
});
