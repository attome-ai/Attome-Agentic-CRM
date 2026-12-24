import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { apiErrorOf } from '@attome/base';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { DashboardPageRecordComponent } from './dashboard-page-record.component';

describe('DashboardPageRecordComponent', () => {
  function open(id: string | null, get = vi.fn(() => of({ id: 'p2', data: { dashboard_id: 'd1' } as Record<string, unknown> }) as unknown)) {
    TestBed.configureTestingModule({ imports: [DashboardPageRecordComponent], providers: [...pageProviders({}), { provide: EntityService, useValue: { get } }] });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(DashboardPageRecordComponent);
    fixture.componentRef.setInput('id', id);
    const draw = () => { for (let n = 0; n < 3; n++) { fixture.detectChanges(); TestBed.tick(); } };
    draw();
    return { get, navigate, draw, root: fixture.nativeElement as HTMLElement };
  }

  // regression: opened from its address, a page said that it had no dashboard, and led nowhere.
  it('leads to the page in the designer of its dashboard', () => {
    const { get, navigate } = open('p2');
    expect(get).toHaveBeenCalledWith('dashboard_page', 'p2');
    expect(navigate).toHaveBeenCalledWith(['/xrm/dashboard', 'd1', 'design'], { queryParams: { page: 'p2' }, replaceUrl: true });
  });

  it('says where pages are made, for a new one and for one no dashboard has', () => {
    const made = open(null);
    expect(made.get).not.toHaveBeenCalled();
    expect(made.root.textContent).toContain('dashboardForm.pagesAreMade');
    TestBed.resetTestingModule();
    const alone = open('p3', vi.fn(() => of({ id: 'p3', data: {} })));
    expect(alone.navigate).not.toHaveBeenCalled();
    expect(alone.root.textContent).toContain('dashboardForm.pageAlone');
    expect(alone.root.querySelector('a')?.getAttribute('href')).toBe('/xrm/entity/attome_dashboard/list');
  });

  it('can be tried again when it could not be read', () => {
    const { get, draw, root } = open('p2', vi.fn(() => throwError(() => apiErrorOf(500, { error: 'internal', message: 'x' }, null))));
    expect(root.textContent).toContain('words for the error');
    root.querySelector<HTMLButtonElement>('button')!.click();
    draw();
    expect(get).toHaveBeenCalledTimes(2);
  });
});
