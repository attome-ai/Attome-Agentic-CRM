import type { RecordValues } from './record-page';

/** The record something is done with, as it is stored at that moment. */
export interface ActedRecord {
  id: string;
  values: RecordValues;
  /** Its `row_version`, for a request that must not cross another change. */
  version: number;
}

/** What came of it. */
export interface RecordActionResult {
  /** What to say about it, in the reader's words. */
  text?: string;
  /** `info` when it is not done yet: it waits for an approval. */
  tone?: 'good' | 'info';
  /** An address for somebody else: the customer's page of a quote. */
  link?: string;
  /** The record to go on with: the order that was made of a quote. */
  open?: { entity: string; id: string };
}

/**
 * One step on the way of a record of its type, for the bar under its name:
 * reached while the field holds one of the states. The first of them is what
 * the step is called before that.
 */
export interface RecordStep {
  field: string;
  states: readonly string[];
}

/** What is made of a record at the end of its way: a quote's order. */
export interface RecordOutcome {
  /** Its type, and its link back to the record. */
  entity: string;
  via: string;
  /** What the last step of the bar is called, reached once there is one. */
  stepKey: string;
}

/** The steps of a record whose way is told by one field. */
export function stepsOf(field: string, ...states: string[]): RecordStep[] {
  return states.map(state => ({ field, states: [state] }));
}

/**
 * Something done with one record that is not changing its fields: a quote is
 * sent, an invoice issued.
 */
export interface RecordAction {
  key: string;
  labelKey: string;
  /** What it is called once the record it makes is there (`EntityRouteOverride.becomes`): it opens that one then. */
  madeKey?: string;
  /** Its Line Awesome class. */
  icon: string;
  /** The page's one coloured button, a button beside it, or first in the "More" menu. */
  place: 'main' | 'button' | 'menu';
  /** It takes something away: drawn in red. */
  danger?: boolean;
  /** The privilege it takes; nobody else is offered it. */
  needs?: string;
  /** Also offered while the record is filled in or changed, which is then saved first. */
  savesFirst?: boolean;
  /** Whether it can be done with a record that holds these values. */
  fits(values: RecordValues): boolean;
  /** Does it, and asks first where it should. Null when the person thought better of it. */
  run(record: ActedRecord): Promise<RecordActionResult | null>;
}

/** Makes the actions of a record type. It is called where `inject()` works. */
export type RecordActionsFactory = () => readonly RecordAction[];
