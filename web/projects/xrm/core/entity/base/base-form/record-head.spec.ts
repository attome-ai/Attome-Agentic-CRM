import type { FieldSchema } from '@attome/xrm';
import { describe, expect, it } from 'vitest';
import { headFacts, headState, headSteps } from './record-head';

const field = (name: string, field_type: FieldSchema['field_type'], more: Partial<FieldSchema> = {}): FieldSchema => ({
  id: name, entity_id: 'e', name, display_name: name, field_type, options: null, sort_order: 0, is_required: false, ...more,
});
const lookup = (name: string, target_entity_name: string, more: Partial<FieldSchema> = {}) =>
  field(name, 'lookup', { options: { target_entity_id: 't', target_entity_name, display_field: 'name' } as FieldSchema['options'], ...more });

const QUOTE = [
  field('discount_total', 'currency'), field('expires_on', 'date'), field('grand_total', 'currency'), field('name', 'text'),
  lookup('account_ref', 'account'), lookup('opportunity_ref', 'opportunity'), field('status', 'choice'), lookup('assigned_to', 'user_account'),
];

describe('what stands under a record\'s name', () => {
  it('says who it is for, how much, by when and whose it is, in that order', () => {
    const facts = headFacts(QUOTE, {
      account_ref: 'a1', opportunity_ref: 'o1', discount_total: '10', grand_total: '109940', expires_on: '2027-01-21', assigned_to: 'u1',
    });
    expect(facts.map(({ field: { name }, named }) => [name, named])).toEqual([
      ['account_ref', false], ['grand_total', false], ['expires_on', true], ['assigned_to', true],
    ]);
  });

  it('starts with the record\'s number, unless its name says it', () => {
    const fields = [field('ticket_number', 'text'), lookup('requester_id', 'user_account', { is_required: true })];
    const values = { ticket_number: 'CS-2027-00012', requester_id: 'u1' };
    expect(headFacts(fields, values, () => true, 'The unit on the roof stopped').map(fact => fact.field.name)).toEqual(['ticket_number', 'requester_id']);
    for (const title of ['CS-2027-00012', 'Case CS-2027-00012']) expect(headFacts(fields, values, () => true, title).map(fact => fact.field.name)).toEqual(['requester_id']);
  });

  it('leaves out what is empty and what this person may not see', () => {
    expect(headFacts(QUOTE, { grand_total: null, account_ref: '' })).toEqual([]);
    expect(headFacts(QUOTE, { grand_total: '5', account_ref: 'a1' }, name => name !== 'grand_total').map(fact => fact.field.name)).toEqual(['account_ref']);
  });

  it('names a required link when none of the usual ones is there', () => {
    const fields = [lookup('ticket_ref', 'service_ticket'), lookup('asset_ref', 'asset', { is_required: true })];
    expect(headFacts(fields, { ticket_ref: 't1', asset_ref: 'x1' }).map(fact => fact.field.name)).toEqual(['asset_ref']);
  });

  it('is not misled by a field that only sounds like an amount or a day', () => {
    expect(headFacts([field('value', 'text'), field('due_date', 'text')], { value: 'high', due_date: 'soon' })).toEqual([]);
  });

  it('marks the record by its status before its stage', () => {
    const fields = [field('stage', 'choice'), field('payment_status', 'choice'), field('status', 'choice')];
    expect(headState(fields, { stage: 'proposal', payment_status: 'open', status: 'sent' })?.name).toBe('status');
    expect(headState(fields, { stage: 'proposal', payment_status: 'open' })?.name).toBe('payment_status');
    expect(headState(fields, { stage: 'proposal' })?.name).toBe('stage');
    expect(headState(fields, {})).toBeNull();
  });
});

describe('how far a record is', () => {
  const FIELDS = [field('status', 'choice'), field('payment_status', 'choice')];
  const WAY = [{ field: 'status', states: ['draft'] }, { field: 'status', states: ['issued', 'sent'] }, { field: 'payment_status', states: ['paid'] }];
  const steps = (values: Record<string, unknown>, lang = 'en', shown?: (name: string) => boolean) =>
    headSteps(WAY, FIELDS, values, lang, shown)?.map(step => `${step.state} ${step.label}`) ?? null;

  it('is told by the last step it has reached, in the words of the state it is in', () => {
    expect(steps({ status: 'draft' })).toEqual(['now Draft', 'ahead Issued', 'ahead Paid']);
    expect(steps({ status: 'sent', payment_status: 'overdue' })).toEqual(['done Draft', 'now Sent', 'ahead Paid']);
    expect(steps({ status: 'sent', payment_status: 'paid' })).toEqual(['done Draft', 'done Issued', 'now Paid']);
    expect(steps({ status: 'draft' }, 'ar')?.[0]).toBe('now مسودة');
  });

  it('is not told of one that left the way, nor to somebody who may not see it', () => {
    expect(steps({ status: 'void' })).toBeNull();
    expect(steps({})).toBeNull();
    expect(steps({ status: 'draft' }, 'en', name => name !== 'payment_status')).toBeNull();
    expect(headSteps(WAY, [FIELDS[0]], { status: 'draft' }, 'en')).toBeNull();
  });
});
