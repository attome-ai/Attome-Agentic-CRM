import type { ChoiceOptions, FieldSchema } from '@attome/xrm';
import { apiName } from '@attome/xrm/core/admin/data';

/** What becomes of a record type or a field of the other system: it goes into one that is here, into a new one, or nowhere. */
export type MapAction = 'map' | 'create' | 'skip';

/** One value of a choice field, and the choice here it becomes; `null` adds it. */
export interface ChoiceMapping { source: string; target: string | null }

export interface FieldMapping {
  source: string;
  source_label: string;
  source_type: string;
  action: MapAction;
  target: string;
  field_type: string;
  type_mismatch: boolean;
  /** The type a link points to, by its name there. */
  lookup_target: string | null;
  choices: ChoiceMapping[];
}

export interface TypeMapping {
  source: string;
  source_label: string;
  action: MapAction;
  target: string;
  attributes: FieldMapping[];
}

export interface PersonMapping { source: string; name: string; email: string | null; target: string | null }

export interface ModelMapping { entities: TypeMapping[]; users: PersonMapping[]; roles: ChoiceMapping[] }

/** Something in a saved mapping that cannot run. */
export interface MappingProblem { source: string; field: string | null; fault: string; target: string }

export interface SourceField { name: string; label: string; attome_type: string; lookup_target: string | null; choices: string[] }
export interface SourceType { name: string; label: string; fields: SourceField[] }

/** The most letters an API name has in a mapping. */
const NAME = 48;
/** What the kind of a new field can be; `lookup` only for a link. */
export const KINDS: readonly string[] = ['text', 'rich_text', 'number', 'currency', 'date', 'date_time', 'time', 'bool', 'choice'];

export function withType(mapping: ModelMapping, source: string, change: Partial<TypeMapping>): ModelMapping {
  return { ...mapping, entities: mapping.entities.map(type => (type.source === source ? { ...type, ...change } : type)) };
}

export function withField(type: TypeMapping, source: string, change: Partial<FieldMapping>): TypeMapping {
  return { ...type, attributes: type.attributes.map(field => (field.source === source ? { ...field, ...change } : field)) };
}

export function withPerson(mapping: ModelMapping, source: string, target: string | null): ModelMapping {
  return { ...mapping, users: mapping.users.map(person => (person.source === source ? { ...person, target } : person)) };
}

/** The name a new field or type gets from what it is called there. */
export function newName(name: string): string {
  const own = apiName(name.replace(/__c$/, '').replace(/([a-z0-9])([A-Z])/g, '$1_$2')) || 'field';
  return own.slice(0, NAME).replace(/_+$/, '');
}

/** Whether `name` can be the API name of a new type or field. */
export function fitsAsName(name: string): boolean { return name.length <= NAME && /^[a-z][a-z0-9_]*$/.test(name); }

/** `Account__c`, `accounts` and `ACCOUNT` are one word. */
function word(name: string): string {
  return name.replace(/__c$/, '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/ies$/, 'y').replace(/([^s])s$/, '$1');
}

/** Whether the values of a field of one kind can go into a field of another. */
export function fits(from: string, into: string): boolean {
  const amounts = ['number', 'currency'];
  return from === into || into === 'text' || (from === 'text' && into === 'rich_text') || (amounts.includes(from) && amounts.includes(into))
    || (from === 'date' && into === 'date_time');
}

type Target = Pick<FieldSchema, 'name' | 'display_name' | 'field_type' | 'options'>;

/** The choices a field here has. */
export function choicesOf(field: Pick<FieldSchema, 'options'> | null | undefined): readonly string[] {
  return (field?.options as Partial<ChoiceOptions> | null | undefined)?.choices ?? [];
}

/** `field` going into `target`, with the choices of the same name matched. */
export function into(field: FieldMapping, target: Target, from: SourceField | undefined): Partial<FieldMapping> {
  const here = choicesOf(target);
  return {
    action: 'map', target: target.name, field_type: target.field_type, type_mismatch: !!from && !fits(from.attome_type, target.field_type),
    choices: field.choices.map(({ source }) => ({ source, target: here.find(choice => word(choice) === word(source)) ?? null })),
  };
}

/** `field` as a new field of the type its own type goes into. */
export function asNew(field: FieldMapping, from: SourceField | undefined): Partial<FieldMapping> {
  return {
    action: 'create', target: newName(field.source), field_type: from?.attome_type ?? 'text', type_mismatch: false,
    choices: field.choices.map(({ source }) => ({ source, target: null })),
  };
}

/** The type's fields for the record type it goes into now: each into the field of the same name, else a new one; what is left out stays out. */
export function matched(type: TypeMapping, here: readonly Target[], there: SourceType | undefined): FieldMapping[] {
  return type.attributes.map(field => {
    if (field.action === 'skip') return field;
    const from = there?.fields.find(one => one.name === field.source);
    const names = [word(field.source), word(field.source_label)];
    const same = here.find(one => names.includes(word(one.name)) || names.includes(word(one.display_name)));
    return { ...field, ...(same ? into(field, same, from) : asNew(field, from)) };
  });
}

/** The fields here that more than one field there goes into, with the names of those. */
export function shared(type: TypeMapping): ReadonlyMap<string, string[]> {
  const all = new Map<string, string[]>();
  for (const { action, target, source_label } of type.attributes) {
    if (action === 'map') all.set(target, [...(all.get(target) ?? []), source_label]);
  }
  return new Map([...all].filter(([, names]) => names.length > 1));
}
