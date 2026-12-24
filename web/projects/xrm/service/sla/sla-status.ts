import type { SlaPauseReason } from './sla.service';

/** A ticket's clock as the server keeps it. */
export interface TicketClock {
  state: 'running' | 'paused';
  paused_reason: SlaPauseReason | null;
}

/**
 * How a ticket stands against its time target, read from the ticket's own
 * columns, so the mark on a record, a list cell and a spec share it:
 *
 * - `resolved` / `resolved_breached`: solved or closed, in time or late.
 * - `not_calculated`: it has a target but no due time, with the reason when the server gave one.
 * - `breached`: the server has marked it late.
 * - `paused`: the clock stands still. Without the clock itself, a ticket that
 *   waits for its customer counts as paused: the server pauses those by itself.
 * - `overdue`: past its due time, not yet marked by the server.
 * - `warning`: close to it; the server has warned.
 * - `due`: on time.
 *
 * `null` for a ticket without a time target.
 */
export type SlaBadgeKind =
  | 'resolved' | 'resolved_breached' | 'not_calculated' | 'breached' | 'paused' | 'overdue' | 'warning' | 'due';

export interface SlaBadgeState {
  kind: SlaBadgeKind;
  /** The due time, when there is one. */
  dueAt: Date | null;
  /** Why there is no due time, or why the clock is paused. */
  reason: string | null;
}

/** Whether a ticket is solved or closed. */
export function isSolved(ticket: Readonly<Record<string, unknown>>): boolean {
  return ticket['resolved_at'] != null || ticket['status'] === 'resolved' || ticket['status'] === 'closed';
}

function parseDate(value: unknown): Date | null {
  if (typeof value !== 'string' || value === '') return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function slaBadgeState(
  ticket: Readonly<Record<string, unknown>> | null, now: number, clock: TicketClock | null = null,
): SlaBadgeState | null {
  if (!ticket) return null;
  const dueAt = parseDate(ticket['resolution_due_at']);
  const calc = ticket['sla_calculation_status'];
  const hasPolicy = ticket['sla_policy_id'] != null && ticket['sla_policy_id'] !== '';
  if (!hasPolicy && !dueAt && calc == null) return null;

  const breached = ticket['sla_breached'] === true;
  if (isSolved(ticket)) return { kind: breached ? 'resolved_breached' : 'resolved', dueAt, reason: null };

  if (calc === 'unresolved') {
    const reason = ticket['sla_unresolved_reason'];
    return { kind: 'not_calculated', dueAt: null, reason: typeof reason === 'string' ? reason : null };
  }
  if (!dueAt) return { kind: 'not_calculated', dueAt: null, reason: null };
  if (breached) return { kind: 'breached', dueAt, reason: null };
  const paused = clock ? clock.state === 'paused' : ticket['status'] === 'waiting_on_customer';
  if (paused) return { kind: 'paused', dueAt, reason: clock?.paused_reason ?? 'waiting_customer' };
  if (dueAt.getTime() < now) return { kind: 'overdue', dueAt, reason: null };
  if (ticket['sla_warned'] === true) return { kind: 'warning', dueAt, reason: null };
  return { kind: 'due', dueAt, reason: null };
}
