import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { testChoice, testField } from '../../../testing/list';
import { recordProviders } from '../../../testing/record';
import { Happenings, namedFields, withoutEchoes } from './happenings';
import type { TimelineEntry } from './timeline/record-timeline.service';

function entry(id: string, kind: TimelineEntry['kind'], detail: object, occurred_at = '2026-12-28T08:25:01.681Z'): TimelineEntry {
  return {
    kind, occurred_at, source_entity: 'audit_header', source_id: id, summary: 'as the server says it', detail, actor: 'u1', actor_kind: 'person', run_id: null,
    source_record: { entity: 'quote', id: 'q1' }, pinned: false,
  };
}

describe('withoutEchoes', () => {
  const left = (...entries: TimelineEntry[]) => withoutEchoes(entries).map(one => one.source_id);
  const moved = entry('moved', 'state_transition', { field_name: 'status', old_value: 'draft', new_value: 'sent' });

  it('leaves out the change that only moved the record to another state', () => {
    expect(left(entry('plain', 'audit_event', { operation: 'updated', event_name: 'state_transition', changed_fields: ['status'] }), moved)).toEqual(['moved']);
  });

  it('keeps a change that did more, one with a name of its own, and one of another moment', () => {
    expect(left(entry('more', 'audit_event', { operation: 'updated', changed_fields: ['status', 'amount'] }), moved)).toEqual(['more', 'moved']);
    expect(left(entry('named', 'audit_event', { operation: 'updated', event_name: 'quote.guest_link_created', changed_fields: [] }), moved)).toEqual(['named', 'moved']);
    expect(left(entry('later', 'audit_event', { operation: 'updated', changed_fields: ['status'] }, '2026-12-28T09:00:00Z'), moved)).toEqual(['later', 'moved']);
  });

  it('says once that a record was created', () => {
    expect(left(
      entry('named', 'audit_event', { operation: 'created', event_name: 'sales.order.created', changed_fields: [] }, '2026-12-28T08:25:01.9Z'),
      entry('plain', 'audit_event', { operation: 'created', changed_fields: ['name', 'status'] }),
      entry('first', 'state_transition', { field_name: 'status', old_value: null, new_value: 'draft' }),
    )).toEqual(['named']);
  });
});

describe('namedFields', () => {
  it('lets an amount stand for its currency and its rate', () => {
    expect(namedFields(['amount', 'amount_currency', 'amount_rate', 'base_rate'])).toEqual(['amount', 'base_rate']);
  });
});

describe('Happenings', () => {
  async function words() {
    TestBed.configureTestingModule({ providers: recordProviders({ entity: 'quote', name: 'Quote', fields: [
      testChoice('status', ['draft', 'sent']), testField('due_date', 'date', { display_name: 'Due' }), testField('amount', 'currency', { display_name: 'Amount' }),
      testField('note', 'text', { display_name: 'Remark' }), testField('ref', 'text', { display_name: 'Reference' }),
    ] }).providers });
    const happenings = TestBed.inject(Happenings);
    // The names of the fields are asked for once somebody needs them.
    happenings.value('quote', 'status', 'draft');
    await new Promise(done => setTimeout(done));
    return happenings;
  }

  it('says a move from state to state, and what a change touched', async () => {
    const happenings = await words();
    expect(happenings.text(entry('a', 'state_transition', { field_name: 'status', old_value: 'draft', new_value: 'sent' }))).toBe('recordTimeline.moved status Draft Sent');
    expect(happenings.text(entry('b', 'audit_event', { operation: 'updated', changed_fields: ['due_date', 'amount', 'amount_currency'] }))).toBe('recordTimeline.changed Due and Amount');
    expect(happenings.text(entry('c', 'audit_event', { operation: 'updated', changed_fields: ['due_date', 'amount', 'note', 'ref'] }))).toBe('recordTimeline.changedMore Due, Amount, Remark 1');
  });

  it('names a masked move without its values', async () => {
    expect((await words()).text(entry('a', 'state_transition', { field_name: 'status', masked: true }))).toBe('recordTimeline.changed status');
  });

  it('gives an event its own words, and an operation those of the history', async () => {
    const happenings = await words();
    expect(happenings.text(entry('a', 'audit_event', { operation: 'updated', event_name: 'sales.order.confirmed' }))).toBe('Order confirmed');
    expect(happenings.operation('soft_deleted')).toBe('Soft deleted');
  });

  it('takes the text of a message, a note and an activity, and says what they are beside it', async () => {
    const happenings = await words();
    const note = entry('n', 'note', { note_text: '<p>Wants <b>two</b> units</p>' });
    expect([happenings.text(note), happenings.kind(note)]).toEqual(['Wants two units', 'recordTimeline.one.note']);
    const call = entry('c', 'activity', { subject: 'Follow up', activity_type: 'phone_call' });
    expect([happenings.text(call), happenings.kind(call), happenings.icon(call)]).toEqual(['Follow up', 'Phone call', 'las la-phone']);
    expect(happenings.kind(entry('m', 'state_transition', {}))).toBe('');
  });

  it('writes an amount with the currency of its record', async () => {
    expect((await words()).value('quote', 'amount', '89700.0', { currency: 'EUR' })).toContain('EUR');
  });
});
