import { CHOICE_LABELS_AR } from './choice-label.ar';

/** Days whose name does not end the usual way. */
const DAYS = /^(?:date_of_birth|end_of_(?:life|support)|expected_close|(?:period|planned|leave)_(?:start|end)|planned_due|target_start|notice_deadline|(?:due|needed|review)_by|(?:review|evidence)_due|next_review|week_of|knowledge_cutoff)$/;
/** A stored code: lower case words joined by `_` or `-`. */
const CODE = /^[a-z][a-z0-9]*(?:[_-][a-z0-9]+)*$/;

/** Words a code writes small and a person does not. */
const SPELLED: ReadonlyMap<string, string> = new Map([
  ...['ai', 'api', 'csv', 'dhl', 'erp', 'gdpr', 'hr', 'it', 'oidc', 'pdf', 'pdpl', 'sms', 'smsa', 'url'].map(word => [word, word.toUpperCase()] as const),
  ['linkedin', 'LinkedIn'], ['whatsapp', 'WhatsApp'],
]);

/**
 * What a person reads for a stored choice value: the field's own label
 * (`option_labels`), else the shared Arabic one, else the code written as
 * words (`in_progress` reads "In progress", `sms` reads "SMS"). A value that
 * is not a code ("Net 30", "SAR") is shown as it is stored.
 */
export function choiceText(
  value: string,
  labels: Readonly<Record<string, string>> | null | undefined,
  lang: string,
): string {
  const own = labels?.[value];
  if (own) return own;
  if (lang === 'ar' && Object.hasOwn(CHOICE_LABELS_AR, value)) return CHOICE_LABELS_AR[value];
  if (!CODE.test(value)) return value;
  const words = value.split(/[_-]/).map(word => SPELLED.get(word) ?? word).join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Whether a date-and-time field holds a calendar day (`due_date`,
 * `ordered_on`, `valid_until`): such a value is a day at midnight UTC, and
 * showing it as a time in the reader's zone ("03:00") says something nobody
 * entered.
 */
export function isDayField(name: string): boolean {
  return /(?:^|_)(?:date|on|from|to|until|expiry|day|week)$/.test(name) || DAYS.test(name);
}

/** The stored value's day (`yyyy-mm-dd`), when it is a day at midnight UTC. */
export function dayOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return /^(\d{4}-\d{2}-\d{2})(?:[T ]00:00(?::00(?:\.0+)?)?(?:Z|\+00(?::?00)?))?$/.exec(value.trim())?.[1] ?? null;
}
