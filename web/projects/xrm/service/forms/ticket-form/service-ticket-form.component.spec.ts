import { Component, input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { EntityService, RecordTabPanelsComponent, XrmBaseFormComponent } from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';
import type { EntitySchema } from '@attome/xrm';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { SlaService } from '../../sla/sla.service';
import { ServiceTicketFormComponent } from './service-ticket-form.component';

// The real panels have their own specs and fetch when they open.
@Component({ selector: 'xrm-record-tab-panels', standalone: true, template: '' })
class RecordTabPanelsStubComponent {
  readonly entityName = input.required<string>();
  readonly recordId   = input<string | null>(null);
  readonly tabs       = input.required<XrmFormTabDef[]>();
  readonly activeTab  = input.required<string>();
  readonly idPrefix   = input('entity');
}

const field = (name: string, field_type = 'text', more: object = {}) => ({
  id: name, entity_id: 'e1', name, display_name: name, field_type, options: null, sort_order: 0, is_required: false, ...more,
});
const SCHEMA = {
  id: 'e1', name: 'Ticket', plural_name: 'Tickets', primary_name_attribute: 'title', relationships: [], allowed_actions: ['read', 'create', 'update'],
  fields: [
    field('title', 'text', { is_required: true }), field('ticket_number'),
    field('status', 'choice', { options: { choices: ['open', 'resolved'], multi: false } }),
    field('ticket_type', 'choice', { options: { choices: ['incident', 'request'], multi: false } }),
    field('root_cause'), field('major', 'bool'), field('resolution_code'), field('resolution_due_at', 'date_time'),
    field('site', 'text', { is_custom: true }),
  ],
} as unknown as EntitySchema;
const LATE = { title: 'No cooling', status: 'open', sla_policy_id: 'p', resolution_due_at: '2020-01-01T00:00:00Z' };

describe('ServiceTicketFormComponent', () => {
  let records: Record<string, ReturnType<typeof vi.fn>>;
  let sla: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    records = { getSchema: vi.fn(() => of(SCHEMA)), get: vi.fn() };
    sla = {
      clock: vi.fn(() => of({ state: 'running', paused_reason: null })), pauseClock: vi.fn(() => of({ state: 'paused' })),
      resumeClock: vi.fn(() => of({ state: 'running' })), applyPolicy: vi.fn(() => of(null)), recalculate: vi.fn(),
    };
    TestBed.configureTestingModule({
      imports: [ServiceTicketFormComponent],
      providers: [
        ...pageProviders({ get: () => of({ items: [], total: 0, page: 1, page_size: 20 }) }),
        { provide: EntityService, useValue: records },
        { provide: SlaService, useValue: sla },
      ],
    });
    TestBed.overrideComponent(XrmBaseFormComponent, {
      remove: { imports: [RecordTabPanelsComponent] },
      add: { imports: [RecordTabPanelsStubComponent] },
    });
  });

  function render(data: Record<string, unknown> | null) {
    if (data) records['get'].mockReturnValue(of({ id: 't1', row_version: 1, data }));
    const fixture = TestBed.createComponent(ServiceTicketFormComponent);
    fixture.componentRef.setInput('name', 'service_ticket');
    fixture.componentRef.setInput('id', data ? 't1' : null);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const one = (testId: string) => el.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    const click = (testId: string) => { one(testId)!.click(); fixture.detectChanges(); };
    const sections = () => [...el.querySelectorAll('.xf-section-title')].map(title => title.textContent?.trim());
    return { fixture, el, one, click, sections };
  }

  it('says beside its name how late it is, and carries the tabs every record has', () => {
    const { fixture, one } = render(LATE);
    expect(one('sla-badge')?.dataset['kind']).toBe('overdue');
    expect(one('sla-badge')?.closest('header')).not.toBeNull();
    expect(fixture.componentInstance.tabs().map(tab => tab.id))
      .toEqual(['details', 'activities', 'communications', 'documents', 'notes', 'timeline', 'relationships', 'history']);
  });

  it('pauses the clock with a reason, says so and reads the ticket again', () => {
    const { el, click, one, fixture } = render(LATE);
    expect(one('sla-resume')).toBeNull();
    click('sla-pause');
    const reason = el.querySelector<HTMLInputElement>('input[value="out_of_scope"]')!;
    reason.checked = true;
    reason.dispatchEvent(new Event('change'));
    sla['clock'].mockReturnValue(of({ state: 'paused', paused_reason: 'out_of_scope' }));
    el.querySelector('#pause-clock-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(sla['pauseClock']).toHaveBeenCalledWith('t1', 'out_of_scope');
    expect(records['get']).toHaveBeenCalledTimes(2);
    expect(one('record-outcome')?.textContent).toContain('serviceSla.notice.paused');
    expect(one('sla-badge')?.dataset['kind']).toBe('paused');
    expect(one('sla-resume')).not.toBeNull();
    expect(one('sla-pause')).toBeNull();
  });

  it('says that no time target fits instead of claiming one was set', () => {
    const { click, one } = render({ title: 'x', status: 'open' });
    click('sla-apply');
    expect(one('record-outcome')?.dataset['tone']).toBe('info');
    expect(one('record-outcome')?.textContent).toContain('serviceSla.notice.noPolicy');
  });

  it('names what keeps a ticket without a due time and tries again', () => {
    sla['recalculate'].mockReturnValue(of({ recalculated: true, sla_calculation_status: 'calculated' }));
    const { click, one } = render({ ...LATE, resolution_due_at: null, sla_calculation_status: 'unresolved', sla_unresolved_reason: 'calendar_unresolved' });
    expect(one('sla-unresolved')?.textContent).toContain('serviceSla.reason.calendar_unresolved');
    click('sla-recalculate');
    expect(one('record-outcome')?.textContent).toContain('serviceSla.notice.recalculated');
  });

  it('shows the incident and the solution only when there is something to say about them', () => {
    const plain = render({ title: 'x', status: 'open', ticket_type: 'request', major: false });
    expect(plain.sections()).toEqual(['ticketForm.request', 'ticketForm.work', 'ticketForm.target', 'xrmForm.addedFields']);
    const solved = render({ title: 'x', status: 'resolved', ticket_type: 'incident' });
    expect(solved.sections()).toEqual(['ticketForm.request', 'ticketForm.work', 'ticketForm.incident', 'ticketForm.solution', 'ticketForm.target', 'xrmForm.addedFields']);
  });

  it('asks a new ticket only for the request and who works on it', () => {
    const { one, el, sections } = render(null);
    expect(sections()).toEqual(['ticketForm.request', 'ticketForm.work', 'xrmForm.addedFields']);
    expect(el.querySelector('#ticket_number')).toBeNull();
    expect(one('sla-badge')).toBeNull();
    expect(one('sla-apply')).toBeNull();
  });
});
