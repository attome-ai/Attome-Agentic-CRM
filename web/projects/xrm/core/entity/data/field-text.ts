import { Injectable, Pipe, PipeTransform, inject } from '@angular/core';
import { LangService, LocalFormat, inRow } from '@attome/base';
import {
  ChoiceOptions, FieldSchema, FormulaOptions, LookupOptions, NumberOptions, TextOptions, choiceText, dayOf, isDayField, pairOf,
} from '@attome/xrm';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

/** What is known about the field a value belongs to. */
export interface FieldShape {
  name: string;
  /** The field's type; a list drawn without one reads it from the value. */
  type?: string | null;
  /** The field's own words for its choices. */
  labels?: Readonly<Record<string, string>> | null;
  /** The record type a lookup points at. */
  target?: string | null;
  /** The field beside it that says of which type its record is (`record_id` and `entity_name`). */
  pair?: string | null;
  /** How many decimals its amount keeps where the currency has fewer. */
  decimals?: number | null;
}

/** A field as the record type's schema describes it. */
export function fieldShape(field: Pick<FieldSchema, 'name' | 'field_type' | 'options'>): FieldShape {
  const options = field.options as Partial<ChoiceOptions & LookupOptions & FormulaOptions & NumberOptions> | null;
  const type = field.field_type;
  return {
    name: field.name,
    type: type === 'formula' ? options?.result_type ?? null : type === 'rollup' ? options?.result_type ?? type : type,
    labels: options?.option_labels ?? null,
    target: options?.target_entity_name ?? null,
    pair: pairOf(field),
    decimals: options?.decimals ?? null,
  };
}

/** The fields a person sees of these: the type of a record goes with the record they pick, so it is not asked for by itself. */
export function withoutPairs(fields: readonly FieldSchema[]): FieldSchema[] {
  const said = new Set(fields.map(pairOf));
  return fields.filter(field => !said.has(field.name));
}

/** What a text holds, so it can be opened: an email address, a phone number, a web address. */
export type TextKind = 'text' | 'email' | 'tel' | 'url';

/** What its builder chose for the field, else what its name says. */
export function textKind(field: Pick<FieldSchema, 'name' | 'field_type' | 'options'>): TextKind {
  const chosen = field.field_type === 'text' ? (field.options as TextOptions | null)?.text_type : null;
  if (chosen) return chosen;
  const name = field.name.toLowerCase();
  if (/(?:^|_)email$/.test(name)) return 'email';
  if (/(?:^|_)(?:phone|mobile)$/.test(name)) return 'tel';
  if (/(?:^|_)(?:url|link|website)$/.test(name)) return 'url';
  return 'text';
}

const SEVERAL_LINES = 500;
const LONG_NAME = /(?:^|_)(?:description|notes?|comments?|summary|address|instructions|terms|details|reason|message|remarks|scope|justification|body)$/;

/** Whether a text field needs a box of several lines. */
export function isLongText(field: Pick<FieldSchema, 'name' | 'field_type' | 'options' | 'max_length'>): boolean {
  if (field.field_type !== 'text' || textKind(field) !== 'text') return false;
  return field.max_length ? field.max_length >= SEVERAL_LINES : LONG_NAME.test(field.name);
}

/** Whether a field says where its record stands, so its value is drawn as a state. */
export function holdsState(field: Pick<FieldShape, 'name'>): boolean {
  return /(?:^|_)(?:status|stage|state)$/.test(field.name);
}

/** Whether a field's number is so many of a hundred: `discount_percent`. */
export function holdsPercent(field: Pick<FieldShape, 'name'>): boolean {
  return /(?:^|_)(?:percent|pct|percentage)$/.test(field.name);
}

/** Whether a plain number is an amount of money, when its record says in which currency: `amount`, `contract_value`. */
export function holdsAmount(field: Pick<FieldShape, 'name'>): boolean {
  return /(?:^|_)(?:amount|value|price|cost|budget|fee|balance|revenue)$/.test(field.name);
}

/** Whether an amount is the price of one, which may be finer than its currency: `unit_price`. */
function holdsPrice({ name, decimals }: FieldShape): boolean {
  return !!decimals || /(?:^|_)price$/.test(name);
}

/**
 * The record type an id in this field belongs to: the lookup's own, the one
 * named by the field it is paired with (`regarding_id` and
 * `regarding_entity`), or a person for a field like `assigned_to`.
 */
export function targetOf(field: Pick<FieldSchema, 'name' | 'field_type' | 'options'>, row?: Readonly<Record<string, unknown>> | null): string | null {
  return targetIn(fieldShape(field), row) ?? (field.field_type === 'lookup' && PERSON_FIELD.test(field.name) ? PERSON : null);
}

/** The record type an id belongs to, as far as its field or its record says so. */
export function targetIn({ target, pair }: FieldShape, row?: Readonly<Record<string, unknown>> | null): string | null {
  const paired = pair ? row?.[pair] : null;
  return target ?? (typeof paired === 'string' && paired ? paired : null);
}

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?)?$/;
/** Whether a stored value is a day or a moment. */
export function isDate(value: unknown): value is string {
  return typeof value === 'string' && DATE.test(value);
}

/** Fields that name a person on every record type. */
const PERSON_FIELD = /^(?:created|updated|modified|deleted|assigned|approved|requested|decided)_by$|^(?:owner|assignee|assigned_to|user|manager)(?:_ref|_id|_user_ref)?$/;
const LONGEST = 80;

/**
 * The visible text of a stored rich-text value. `DOMParser` builds an inert
 * document: nothing in it runs or loads, and only its text is read back.
 */
export function richTextToPlainText(html: string): string {
  if (!html) return '';
  // A space before every tag keeps the words of two paragraphs apart.
  const doc = new DOMParser().parseFromString(html.replace(/</g, ' <'), 'text/html');
  return (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * A stored value the way a person reads it: a choice by its label, a person
 * or another record by its name, a day, an amount with its currency. Lists,
 * boards, histories and requests all write their values through it. Nothing
 * stored gives an empty text.
 */
@Injectable({ providedIn: 'root' })
export class FieldText {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(RecordNames);

  /** `row` holds the record's other values: an amount finds its currency there. */
  of(value: unknown, field: FieldShape, row?: Readonly<Record<string, unknown>> | null): string {
    if (value === null || value === undefined || value === '') return '';
    if (Array.isArray(value)) return inRow(value.map(one => this.of(one, field, row)).filter(Boolean), this.lang);
    if (typeof value === 'object') return this.object(value as Record<string, unknown>);
    const text = String(value).trim();
    switch (field.type) {
      case 'bool': return this.yesNo(text);
      case 'choice': return choiceText(text, field.labels, this.lang.current());
      case 'lookup': return ID.test(text) ? this.name(text, field, row) : text;
      case 'currency': return this.amount(text, field, this.currency(field.name, row)) || text;
      case 'number':
      case 'rollup': return this.number(text, field, row);
      case 'rich_text': return shorten(richTextToPlainText(text));
      case 'date': return this.format.day(dayOf(text) ?? text) || text;
      case 'time': return /^\d{2}:\d{2}/.test(text) ? text.slice(0, 5) : text;
      default: return typeof value === 'boolean' ? this.yesNo(text) : this.guess(text, field, row);
    }
  }

  /** A value whose field type is not known, or is plain text. */
  private guess(text: string, field: FieldShape, row?: Readonly<Record<string, unknown>> | null): string {
    if (DATE.test(text)) {
      const day = dayOf(text);
      return day && (text.length === 10 || isDayField(field.name)) ? this.format.day(day) : this.format.moment(text);
    }
    if (ID.test(text)) return this.name(text, field, row);
    return field.labels ? choiceText(text, field.labels, this.lang.current()) : shorten(text);
  }

  private name(id: string, field: FieldShape, row?: Readonly<Record<string, unknown>> | null): string {
    const target = targetIn(field, row) ?? (PERSON_FIELD.test(field.name) ? PERSON : null);
    return this.names.record(target, id) ?? '';
  }

  private yesNo(text: string): string {
    const yes = ['true', '1', 't'].includes(text.toLowerCase());
    const no = ['false', '0', 'f'].includes(text.toLowerCase());
    return yes || no ? this.lang.translate(yes ? 'ui.yes' : 'ui.no') : text;
  }

  private number(text: string, field: FieldShape, row?: Readonly<Record<string, unknown>> | null): string {
    const amount = Number(text);
    if (!Number.isFinite(amount)) return text;
    if (holdsPercent(field)) return this.format.percent(amount / 100, 2);
    const currency = holdsAmount(field) ? this.currency(field.name, row) : null;
    return (currency && this.amount(text, field, currency)) || this.format.number(amount);
  }

  private amount(text: string, field: FieldShape, currency: string | null): string {
    return holdsPrice(field) ? this.format.price(text, currency) : this.format.money(text, currency);
  }

  private currency(name: string, row?: Readonly<Record<string, unknown>> | null): string | null {
    const code = row?.[`${name}_currency`] ?? row?.['currency'];
    return typeof code === 'string' && /^[A-Z]{3}$/.test(code) ? code : null;
  }

  /** An address, a place or another small group of values. */
  private object(value: Record<string, unknown>): string {
    const { lat, lng, latitude, longitude } = value;
    const place = [lat ?? latitude, lng ?? longitude];
    if (place.every(one => typeof one === 'number')) return place.join(', ');
    const parts = Object.values(value).filter(one => typeof one === 'string' || typeof one === 'number').map(String);
    return shorten(inRow(parts, this.lang));
  }
}

function shorten(text: string): string {
  return text.length > LONGEST ? `${text.slice(0, LONGEST - 1).trimEnd()}…` : text;
}

/** `{{ value | fieldText: field }}`: a stored value the way a person reads it. */
@Pipe({ name: 'fieldText', standalone: true, pure: false })
export class FieldTextPipe implements PipeTransform {
  private readonly words = inject(FieldText);

  transform(value: unknown, field: FieldShape, row?: Readonly<Record<string, unknown>> | null): string {
    return this.words.of(value, field, row);
  }
}
