import { type LocalFormat, daysBetween } from '@attome/base';
import { dayOf } from '@attome/xrm';
import type { FieldShape } from './field-text';
import type { RecordValues } from './record-page';

/** Fields that hold a day by which something should have happened. */
const DEADLINE = /^(?:due|close|closing|deadline|expires?|expiry|valid_until|follow_up|next_step|required|expected_(?:close|delivery|completion))(?:_(?:date|on|at|by))?$/;
/** States after which nothing is expected any more. */
const OVER = /^(?:closed|done|complete|finish|paid|cancel|won|lost|resolved|void|convert|reject|expire|accept|declin|archiv|fulfil|deliver|terminat|inactive|written_off)/;

/**
 * The days left until what a field says should have happened: none today, fewer
 * than none once the day has passed. Null for a field that holds no such day, and
 * for a record that does not say it is still open.
 */
export function daysLeft(values: RecordValues, { name, type }: FieldShape, format: Pick<LocalFormat, 'today' | 'dayOf'>): number | null {
  const value = values[name];
  if ((type !== 'date' && type !== 'date_time') || !DEADLINE.test(name) || !value) return null;
  const state = ['status', 'stage', 'state', 'lifecycle_status'].map(each => values[each]).find(each => !!each);
  if (!state || OVER.test(String(state).toLowerCase())) return null;
  return daysBetween(format.today(), dayOf(value) ?? format.dayOf(String(value)));
}
