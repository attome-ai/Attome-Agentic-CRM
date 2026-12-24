import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { SLA_BADGE_TICK_MS, SlaBadgeComponent } from './sla-badge.component';

describe('SlaBadgeComponent', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-09-23T12:00:00Z'));
    TestBed.configureTestingModule({ imports: [SlaBadgeComponent], providers: pageProviders({}) });
  });

  afterEach(() => vi.useRealTimers());

  function render(ticket: Record<string, unknown> | null) {
    const fixture = TestBed.createComponent(SlaBadgeComponent);
    fixture.componentRef.setInput('ticket', ticket);
    fixture.detectChanges();
    const mark = () => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('[data-testid="sla-badge"]');
    return { fixture, mark };
  }

  it('shows nothing for a ticket without a time target', () => {
    expect(render({ status: 'new' }).mark()).toBeNull();
  });

  it('says how much time is left, and when that is', () => {
    const mark = render({ sla_policy_id: 'p', resolution_due_at: '2026-09-23T15:20:00Z' }).mark()!;
    expect(mark.dataset['kind']).toBe('due');
    expect(mark.textContent).toContain('serviceSla.badge.left 3 hrs 20 min');
    expect(mark.title).toContain('serviceSla.badge.dueAt 23 Sept 2026, 15:20');
    expect(mark.querySelector('i')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('says by how much it is late, and only that it is late when nobody knows since when', () => {
    expect(render({ sla_policy_id: 'p', resolution_due_at: '2026-09-21T10:00:00Z', sla_breached: true }).mark()!.textContent)
      .toContain('serviceSla.badge.lateBy 2 days 2 hrs');
    expect(render({ sla_policy_id: 'p', resolution_due_at: '2026-09-23T13:00:00Z', sla_breached: true }).mark()!.textContent)
      .toContain('serviceSla.badge.late');
  });

  it('says that the clock is paused, that it was solved, or why there is no due time', () => {
    const { fixture, mark } = render({ sla_policy_id: 'p', resolution_due_at: '2026-09-23T10:00:00Z' });
    fixture.componentRef.setInput('clock', { state: 'paused', paused_reason: 'on_hold' });
    fixture.detectChanges();
    expect(mark()!.dataset['kind']).toBe('paused');
    expect(mark()!.title).toBe('serviceSla.pauseReasons.on_hold');
    expect(render({ sla_policy_id: 'p', resolved_at: '2026-09-23T10:00:00Z' }).mark()!.textContent).toContain('serviceSla.badge.solvedInTime');
    const unknown = render({ sla_policy_id: 'p', sla_calculation_status: 'unresolved', sla_unresolved_reason: 'business_hours_invalid' }).mark()!;
    expect(unknown.textContent).toContain('serviceSla.badge.noDueTime');
    expect(unknown.title).toBe('serviceSla.reason.business_hours_invalid');
  });

  it('moves from time left to late as time passes', () => {
    const { fixture, mark } = render({ sla_policy_id: 'p', resolution_due_at: '2026-09-23T12:01:30Z' });
    expect(mark()!.dataset['kind']).toBe('due');
    vi.advanceTimersByTime(SLA_BADGE_TICK_MS * 2);
    fixture.detectChanges();
    expect(mark()!.dataset['kind']).toBe('overdue');
  });
});
