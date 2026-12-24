import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { ServiceAdminService, TriageItem, triageColumns } from '../services/service-admin.service';
import { TriageBoardComponent } from './triage-board.component';

const item = (id: string, status: string, created_at: string): TriageItem => ({
  id, title: `Request ${id}`, reference: `REQ-2026-0000${id}`, status, priority: 'high', category: null, created_at, row_version: 3,
});

describe('triageColumns', () => {
  it('groups requests by status, newest first, with every column present', () => {
    const columns = triageColumns([
      item('1', 'new', '2026-10-19T08:00:00Z'),
      item('2', 'new', '2026-10-19T09:00:00Z'),
      item('3', 'rejected', '2026-10-18T09:00:00Z'),
    ]);
    expect(columns['new'].map(i => i.id)).toEqual(['2', '1']);
    expect(columns['triaged']).toEqual([]);
    expect(columns['converted']).toEqual([]);
    expect(columns['rejected'].map(i => i.id)).toEqual(['3']);
  });
});

describe('TriageBoardComponent', () => {
  const svc = { listWorkRequests: vi.fn(), listConversionMaps: vi.fn(), setWorkRequestStatus: vi.fn(), convertWorkRequest: vi.fn() };
  const confirm = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    svc.listWorkRequests.mockReturnValue(of([item('1', 'new', '2026-10-19T08:00:00Z'), item('2', 'triaged', '2026-10-19T07:00:00Z')]));
    svc.listConversionMaps.mockReturnValue(of([{ id: 'm1', name: 'To ticket', target_entity: 'service_ticket' }]));
    svc.setWorkRequestStatus.mockReturnValue(of({}));
    svc.convertWorkRequest.mockReturnValue(of([{ entity: 'service_ticket', id: 't-9' }]));
    TestBed.configureTestingModule({
      imports: [TriageBoardComponent],
      providers: [...pageProviders({}), { provide: ServiceAdminService, useValue: svc }, { provide: DialogService, useValue: { confirm } }],
    });
  });

  function render() {
    const fixture = TestBed.createComponent(TriageBoardComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, el, card: (id: string, button: string) => el.querySelector<HTMLButtonElement>(`[data-id="${id}"] [data-testid="${button}"]`) };
  }

  it('shows each request in its status column', () => {
    const { el } = render();
    const column = (status: string) => el.querySelectorAll(`[data-status="${status}"] [data-testid="triage-card"]`).length;
    expect([column('new'), column('triaged'), column('converted')]).toEqual([1, 1, 0]);
  });

  // regression: four empty columns that never explained themselves.
  it('says once that there is no request yet', () => {
    svc.listWorkRequests.mockReturnValue(of([]));
    const { el } = render();
    expect(el.querySelector('[data-testid="triage-board"]')).toBeNull();
    expect(el.textContent).toContain('serviceTriage.none');
  });

  it('accepts a new request against its version and reloads', () => {
    render().card('1', 'triage-accept')!.click();
    expect(svc.setWorkRequestStatus).toHaveBeenCalledWith(expect.objectContaining({ id: '1', row_version: 3 }), 'triaged');
    expect(svc.listWorkRequests).toHaveBeenCalledTimes(2);
  });

  it('rejects only when asked twice', async () => {
    const { card } = render();
    confirm.mockResolvedValueOnce(false);
    card('1', 'triage-reject')!.click();
    await Promise.resolve();
    expect(svc.setWorkRequestStatus).not.toHaveBeenCalled();
    confirm.mockResolvedValueOnce(true);
    card('1', 'triage-reject')!.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(svc.setWorkRequestStatus).toHaveBeenCalledWith(expect.objectContaining({ id: '1' }), 'rejected');
  });

  it('offers no accept on a triaged request, but converts it and leads to the record it made', () => {
    const { fixture, el, card } = render();
    expect(card('2', 'triage-accept')).toBeNull();
    card('2', 'triage-convert')!.click();
    fixture.detectChanges();
    expect(svc.convertWorkRequest).toHaveBeenCalledWith('2', 'm1');
    expect(el.querySelector('[data-testid="triage-made"] a')?.getAttribute('href')).toBe('/xrm/entity/service_ticket/form?id=t-9');
  });
});
