import { apiErrorOf } from '@attome/base';
import type { ApiError } from '@attome/base';

/** One step of a combined save (`EntityService.saveTogether`). */
export interface SaveStep {
  ref: string;
  method: 'create' | 'update' | 'delete';
  entity: string;
  id?: string;
  if_match?: number;
  body?: Record<string, unknown>;
}

/** The most steps the server takes at once. */
export const MOST_STEPS = 25;

/** What a combined save answers: one result per step. */
export interface StepsAnswer {
  results: {
    ref: string;
    status: number;
    body?: { id?: string; row_version?: number; data?: Record<string, unknown> } | null;
    error?: Record<string, unknown> | null;
  }[];
}

/** The status of a step that did not run because another was refused. */
const NOT_RUN = 424;

/** The step that was refused, and why. The steps after it did not run, and those before it were undone. */
export function refusalIn(answer: StepsAnswer): { ref: string; error: ApiError } | null {
  const refused = answer.results.filter(result => result.status >= 400);
  const first = refused.find(result => result.status !== NOT_RUN) ?? refused.at(0);
  return first ? { ref: first.ref, error: apiErrorOf(first.status, first.error, null) } : null;
}
