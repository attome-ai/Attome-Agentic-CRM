import { describe, expect, it } from 'vitest';
import { slaBadgeState } from './sla-status';

const NOW = Date.parse('2026-09-23T12:00:00Z');
const IN_2H = '2026-09-23T14:00:00Z';
const AGO_2H = '2026-09-23T10:00:00Z';

describe('slaBadgeState', () => {
  it('is null for a missing ticket or one with no time target at all', () => {
    expect(slaBadgeState(null, NOW)).toBeNull();
    expect(slaBadgeState({ status: 'new' }, NOW)).toBeNull();
  });

  it('is `due` while there is time left', () => {
    expect(slaBadgeState({ sla_policy_id: 'p', resolution_due_at: IN_2H }, NOW))
      .toEqual({ kind: 'due', dueAt: new Date(IN_2H), reason: null });
  });

  it('is `warning` once the server has warned', () => {
    expect(slaBadgeState({ sla_policy_id: 'p', resolution_due_at: IN_2H, sla_warned: true }, NOW)?.kind)
      .toBe('warning');
  });

  it('is `breached` once the server has marked it', () => {
    expect(slaBadgeState({ sla_policy_id: 'p', resolution_due_at: AGO_2H, sla_breached: true }, NOW)?.kind)
      .toBe('breached');
  });

  it('is `overdue` when the due time passed and nothing has marked it yet', () => {
    expect(slaBadgeState({ sla_policy_id: 'p', resolution_due_at: AGO_2H, sla_warned: true }, NOW)?.kind)
      .toBe('overdue');
  });

  // regression: a paused ticket past its due time was called overdue.
  it('is `paused` while its clock stands still, and overdue again once it runs', () => {
    const ticket = { sla_policy_id: 'p', resolution_due_at: AGO_2H, status: 'open' };
    expect(slaBadgeState(ticket, NOW, { state: 'paused', paused_reason: 'on_hold' }))
      .toEqual({ kind: 'paused', dueAt: new Date(AGO_2H), reason: 'on_hold' });
    expect(slaBadgeState(ticket, NOW, { state: 'running', paused_reason: null })?.kind).toBe('overdue');
  });

  it('counts a ticket that waits for its customer as paused when the clock is not known', () => {
    const ticket = { sla_policy_id: 'p', resolution_due_at: AGO_2H, status: 'waiting_on_customer' };
    expect(slaBadgeState(ticket, NOW)).toEqual({ kind: 'paused', dueAt: new Date(AGO_2H), reason: 'waiting_customer' });
    expect(slaBadgeState(ticket, NOW, { state: 'running', paused_reason: null })?.kind).toBe('overdue');
  });

  it('is `resolved` (or `resolved_breached`) for a solved or closed ticket', () => {
    expect(slaBadgeState({ sla_policy_id: 'p', resolution_due_at: AGO_2H, resolved_at: AGO_2H }, NOW)?.kind)
      .toBe('resolved');
    expect(slaBadgeState({ sla_policy_id: 'p', status: 'closed', sla_breached: true }, NOW)?.kind)
      .toBe('resolved_breached');
  });

  it('is `not_calculated` with the server\'s reason when there is no due time', () => {
    expect(slaBadgeState({
      sla_policy_id: 'p', sla_calculation_status: 'unresolved', sla_unresolved_reason: 'calendar_unresolved',
    }, NOW)).toEqual({ kind: 'not_calculated', dueAt: null, reason: 'calendar_unresolved' });
    expect(slaBadgeState({ sla_policy_id: 'p', resolution_due_at: null }, NOW))
      .toEqual({ kind: 'not_calculated', dueAt: null, reason: null });
  });
});
