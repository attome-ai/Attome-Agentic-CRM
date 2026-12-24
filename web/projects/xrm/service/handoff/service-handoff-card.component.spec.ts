import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { ServiceHandoffCardComponent } from './service-handoff-card.component';
import { ServiceHandoff, canHandBack, partyIcon } from './service-handoff.service';

const FROM_AGENT: ServiceHandoff = {
  id: 'h1', ticket_id: 't1', from_kind: 'agent', from_ref: 'a1', to_kind: 'user', to_ref: 'u1',
  summary: 'العميل يطلب استرداداً فوق الحد', reasoning: 'Refunds above 1,000 need a supervisor',
  agent_session_ref: 's1', status: 'accepted', created_at: '2027-03-01T08:00:00Z',
  accepted_at: '2027-03-01T08:10:00Z', returned_at: null, row_version: 2,
};

describe('ServiceHandoffCardComponent (AI7-T6)', () => {
  function create(handoff: ServiceHandoff = FROM_AGENT) {
    const get = vi.fn((_: string) => of({ items: [handoff], total: 1, page: 1, page_size: 20 }));
    const post = vi.fn((_: string, __: unknown, ___?: unknown) => of({ ...handoff, status: 'returned' }));
    TestBed.configureTestingModule({ imports: [ServiceHandoffCardComponent], providers: pageProviders({ get, post }) });
    const fixture = TestBed.createComponent(ServiceHandoffCardComponent);
    fixture.componentRef.setInput('ticketId', 't1');
    const changed = vi.fn();
    fixture.componentInstance.changed.subscribe(changed);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, el, get, post, changed };
  }

  it('shows who handed it to whom by name, the agent apart from the person', () => {
    const { el, get } = create();
    expect(get).toHaveBeenCalledWith('/api/v1/service/tickets/t1/handoffs?page=1&page_size=20');
    expect(el.querySelector('[data-from] i')?.className).toContain('la-robot');
    expect(el.querySelector('[data-from]')?.textContent).toContain('name of a1');
    expect(el.querySelector('[data-to]')?.textContent).toContain('name of u1');
    expect(el.textContent).toContain('Refunds above 1,000 need a supervisor');
  });

  it('gives it back only with a note, on the version that was read', () => {
    const { fixture, el, post, changed } = create();
    el.querySelector<HTMLButtonElement>('[data-testid="handoff-back"]')!.click();
    fixture.detectChanges();
    const send = () => { el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true })); fixture.detectChanges(); };
    send();
    expect(post).not.toHaveBeenCalled();
    expect(el.querySelector('[data-note-required]')).not.toBeNull();
    fixture.componentInstance.note.set(' Approved, refund it ');
    send();
    expect(post).toHaveBeenCalledWith('/api/v1/service/handoffs/h1/return', { note: 'Approved, refund it' }, { ifMatch: 2 });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('is taken with one button while it waits, and is gone once it is over', () => {
    const waiting = create({ ...FROM_AGENT, status: 'pending' });
    waiting.el.querySelector<HTMLButtonElement>('[data-testid="handoff-accept"]')!.click();
    expect(waiting.post).toHaveBeenCalledWith('/api/v1/service/handoffs/h1/accept', {}, { ifMatch: 2 });
    TestBed.resetTestingModule();
    expect(create({ ...FROM_AGENT, status: 'returned' }).el.querySelector('[data-handoff]')).toBeNull();
  });

  it('can be given back only while it is open and came from an agent', () => {
    expect(canHandBack(FROM_AGENT)).toBe(true);
    expect(canHandBack({ ...FROM_AGENT, from_kind: 'user' })).toBe(false);
    expect(canHandBack({ ...FROM_AGENT, status: 'returned' })).toBe(false);
    expect(partyIcon('queue')).toContain('la-users');
  });
});
