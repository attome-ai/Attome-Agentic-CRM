/** Handing records over: who can own one, the request, and what came of a batch. */
import type { ReassignOwnerBody } from './record-sharing.service';

export type PrincipalKind = 'user' | 'team';

export interface Principal {
  kind:  PrincipalKind;
  id:    string;
  /** What the route finds the owner by: a person's address, a team's name. */
  label: string;
}

/** `{ user_email }` or `{ team_name }` — exactly one, as the routes require. */
export function principalRef(principal: Principal): { user_email?: string; team_name?: string } {
  return principal.kind === 'user' ? { user_email: principal.label } : { team_name: principal.label };
}

export function reassignBody(entity: string, recordId: string, principal: Principal): ReassignOwnerBody {
  return { entity, record_id: recordId, ...principalRef(principal) };
}

/** One record's result in a bulk Assign — the route is per record and each
 * call is atomic on its own, so a batch is a list of independent outcomes. */
export interface AssignOutcome {
  recordId: string;
  ok:       boolean;
  error?:   string;
}

export function summarizeAssign(outcomes: readonly AssignOutcome[]): {
  succeeded: number;
  failed:    AssignOutcome[];
} {
  const failed = outcomes.filter(o => !o.ok);
  return { succeeded: outcomes.length - failed.length, failed };
}
