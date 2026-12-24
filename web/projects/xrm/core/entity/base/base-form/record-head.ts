import type { FieldSchema } from '@attome/xrm';
import { holdsState, targetOf } from '@attome/xrm/core/entity/data';
import { isEmptyFieldValue } from '@attome/xrm/core/entity/rules';

/** One thing to know about a record at a glance. */
export interface HeadFact {
  field: FieldSchema;
  /** Its name stands before the value: a date or a person says little alone, a customer or an amount enough. */
  named: boolean;
}

type Values = Readonly<Record<string, unknown>>;

/** Which field answers each question, the likeliest first. */
const WHICH = [
  'ticket_number', 'case_number', 'quote_number', 'order_number', 'invoice_number', 'work_order_number', 'tender_number', 'receipt_number',
  'reference_number', 'reference', 'project_code', 'sku', 'asset_tag', 'serial_number',
];
const FOR_WHOM = [
  'account_ref', 'customer_ref', 'counterparty_account_ref', 'contact_ref', 'lead_ref', 'vendor_ref', 'counterparty_vendor_ref',
  'employee_ref', 'organization_id', 'project_ref', 'parent_account_ref',
];
const HOW_MUCH = ['grand_total', 'total_amount', 'amount', 'total', 'total_contract_value', 'one_time_total', 'contract_value', 'value', 'budget', 'budget_amount'];
const BY_WHEN = [
  'due_date', 'valid_until', 'expires_on', 'expected_close_date', 'close_date', 'end_date', 'scheduled_start', 'starts_at', 'expected_date',
  'renewal_date', 'activity_date', 'target_end_date',
];
const WHOSE = ['owner_ref', 'owner_id', 'assigned_to', 'assignee_ref', 'assignee_id', 'relationship_manager_ref', 'buyer', 'submitted_by'];

const AMOUNTS: readonly string[] = ['currency', 'number', 'formula', 'rollup'];
const DAYS: readonly string[] = ['date', 'date_time'];

/**
 * What stands under a record's name (`title`): its number, who it is for, how
 * much, by when and whose it is. Only what the record holds and this person may
 * see; at most one field answers each question.
 */
export function headFacts(
  fields: readonly FieldSchema[], values: Values, shown: (field: string) => boolean = () => true, title = '',
): HeadFact[] {
  const filled = fields.filter(field => shown(field.name) && !isEmptyFieldValue(values[field.name]));
  const first = (names: readonly string[], fits: (field: FieldSchema) => boolean) => {
    for (const name of names) {
      const field = filled.find(one => one.name === name && fits(one));
      if (field) return field;
    }
    return null;
  };
  const linked = (field: FieldSchema) => !!targetOf(field, values);
  const forWhom = first(FOR_WHOM, linked)
    ?? filled.find(field => field.is_required && field.field_type === 'lookup' && linked(field) && !WHOSE.includes(field.name))
    ?? null;
  const facts: (HeadFact | null)[] = [
    fact(first(WHICH, field => field.field_type === 'text' && String(values[field.name]).trim() !== title), false),
    forWhom && { field: forWhom, named: false },
    fact(first(HOW_MUCH, field => AMOUNTS.includes(field.field_type)), false),
    fact(first(BY_WHEN, field => DAYS.includes(field.field_type)), true),
    fact(first(WHOSE, linked), true),
  ];
  return facts.filter(one => one !== null);
}

function fact(field: FieldSchema | null, named: boolean): HeadFact | null {
  return field && { field, named };
}

/** The field that says where a record stands, for the mark beside its name. */
export function headState(fields: readonly FieldSchema[], values: Values, shown: (field: string) => boolean = () => true): FieldSchema | null {
  const states = fields.filter(field =>
    field.field_type === 'choice' && holdsState(field) && shown(field.name) && !isEmptyFieldValue(values[field.name]));
  const rank = ({ name }: FieldSchema) => ['status', 'state'].includes(name) ? 0 : name.endsWith('_status') ? 1 : 2;
  return [...states].sort((a, b) => rank(a) - rank(b))[0] ?? null;
}
