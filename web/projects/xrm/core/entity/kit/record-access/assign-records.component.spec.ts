import { TestBed } from '@angular/core/testing';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../../testing/page-providers';
import { AssignRecordsComponent } from './assign-records.component';

describe('AssignRecordsComponent', () => {
  let put: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    put = vi.fn(() => of({}));
    TestBed.configureTestingModule({
      imports: [AssignRecordsComponent],
      providers: [...pageProviders({ get: vi.fn(() => of({ items: [] })), put }), { provide: EntityService, useValue: {} }],
    });
  });

  function render(recordIds: string[]) {
    const fixture = TestBed.createComponent(AssignRecordsComponent);
    fixture.componentRef.setInput('open', true);
    fixture.componentRef.setInput('entity', 'service_ticket');
    fixture.componentRef.setInput('recordIds', recordIds);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const press = async (testid: string) => {
      el.querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`)!.click();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    return { fixture, page: fixture.componentInstance, el, press };
  }

  it('sends the address of a person and the name of a team', async () => {
    const { page, fixture, press } = render(['r1']);
    page.pick({ value: 'u1', label: 'Ann', note: 'ann@example.com' });
    fixture.detectChanges();
    await press('record-assign-apply');
    expect(put.mock.calls[0][1]).toEqual({ entity: 'service_ticket', record_id: 'r1', user_email: 'ann@example.com' });

    page.close();
    page.choose('team');
    page.pick({ value: 't1', label: 'Support' });
    fixture.detectChanges();
    await press('record-assign-apply');
    expect(put.mock.calls[1][1]).toEqual({ entity: 'service_ticket', record_id: 'r1', team_name: 'Support' });
  });

  it('says which records were not handed over, by name, and tells the page that some were', async () => {
    put.mockImplementation((_: string, body: { record_id: string }) =>
      body.record_id === 'r2' ? throwError(() => ({ kind: 'forbidden', status: 403, message: 'no' })) : of({}));
    const { page, fixture, el, press } = render(['r1', 'r2', 'r3']);
    const closed: boolean[] = [];
    page.closed.subscribe(changed => closed.push(changed));
    page.pick({ value: 'u1', label: 'Ann', note: 'ann@example.com' });
    fixture.detectChanges();
    await press('record-assign-apply');

    expect(el.querySelector('[data-testid="record-assign-summary"]')?.getAttribute('data-tone')).toBe('warning');
    expect(el.querySelector('.row-list')?.textContent).toContain('name of r2');
    expect(el.querySelector('.row-list')?.textContent).toContain('words for the error');
    page.close();
    expect(closed).toEqual([true]);
  });

  it('asks for the new owner first', () => {
    const { el } = render(['r1']);
    expect(el.querySelector<HTMLButtonElement>('[data-testid="record-assign-apply"]')!.disabled).toBe(true);
  });
});
