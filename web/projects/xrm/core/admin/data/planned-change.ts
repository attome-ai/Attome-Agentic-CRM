import { humanise } from './setting-names';

/** One change to the configuration, as a publish or a promotion plans it. */
export interface PlannedChange {
  op: string;
  /** `create`, `update`, `retire`, `noop` or `blocked`. */
  action: string;
  target: Record<string, unknown>;
}

/** A change for a person: what kind of thing it is (see `definitionKind`), its name, and the record type it belongs to. */
export interface ChangeParts { kind: string; name: string; of: string }

/** Which kind of definition each operation is about. */
const KINDS: readonly (readonly [part: string, kind: string])[] = [
  ['label', 'label'], ['state_transition', 'state_transition'], ['state_model', 'state_model'], ['relationship', 'relationship'],
  ['field_profile', 'field_security_profile_field'], ['role', 'role'], ['privilege', 'privilege'], ['access_level', 'role'], ['view', 'view'], ['query', 'query'],
  ['sidebar', 'sidebar_item'], ['rule', 'business_rule'], ['calendar', 'calendar'], ['record', 'record'], ['domain', 'data_domain'],
  ['field', 'attribute'], ['default', 'attribute'], ['model_object', 'metadata_object'], ['entity', 'entity'],
];

/** The parts of a target that name the thing itself, the most telling first. */
const NAMES = ['field', 'view', 'query', 'rule', 'transition', 'condition', 'role', 'profile', 'privilege', 'relationship', 'calendar', 'path', 'domain', 'object_key', 'name'];

/** `add_field` on `{entity: "visit", field: "seen_on"}` as `{kind: "attribute", name: "Seen on", of: "Visit"}`; `typeName` names a record type. Pure. */
export function changeParts(change: Pick<PlannedChange, 'op' | 'target'>, typeName: (entity: string) => string): ChangeParts {
  const target = change.target;
  const text = (key: string) => (typeof target[key] === 'string' ? target[key] : '');
  const kind = KINDS.find(([part]) => change.op.includes(part))?.[1] ?? 'metadata_object';
  const entity = text('entity');
  const of = entity ? typeName(entity) : '';
  if (kind === 'entity' || kind === 'state_model') return { kind, name: of || humanise(text('name')), of: '' };
  if (kind === 'record') {
    const key = target['key'];
    const words = key && typeof key === 'object' ? Object.values(key).filter(one => typeof one === 'string' || typeof one === 'number').join(', ') : '';
    return { kind, name: words || of, of: words ? of : '' };
  }
  if (kind === 'label') {
    const [type, field] = text('object_key').split('.');
    return { kind, name: field ? humanise(field) : typeName(type), of: field ? typeName(type) : '' };
  }
  const name = NAMES.map(key => ({ key, value: text(key) })).find(one => one.value);
  if (!name) return { kind, name: of || humanise(change.op), of: '' };
  const readable = name.key === 'path' ? name.value.split('/').pop()! : name.key === 'transition' ? name.value.split('->').map(humanise).join(' → ') : name.value;
  return { kind, name: ['field', 'privilege'].includes(name.key) ? humanise(readable) : readable, of };
}
