import type { CanvasNode } from '@attome/xrm/canvas';
import { isLabelKey } from '@attome/xrm/core/entity/plan-form';

/**
 * A12-T3: a form document (`attome_model::kinds::form`) and the tree the
 * designer edits: `form` > (`tab` >) `section` > `field` | `related`. What
 * can be typed or chosen (names, columns, when a section shows) sits in
 * `props`, where the settings change it. Saving turns the tree back into the
 * form's `tabs` or `sections`. All pure.
 */

/** What makes a list a table on the form: its columns, whether they are typed in there, and the record's totals under it. */
export interface TableDoc { fields?: string[]; editable?: boolean; totals?: string[] }

/** A list of the records whose lookup `via` holds the form's record. */
export interface RelatedDoc extends TableDoc { entity: string; via?: string; label?: string; label_ar?: string }

/** A form section (A12-T1). */
export interface SectionDoc {
  label: string;
  label_ar?: string;
  columns?: number;
  visible_when?: 'always' | 'any_filled';
  /** Its name alone shows until somebody opens it. */
  folded?: boolean;
  fields?: string[];
  related?: RelatedDoc[];
  components?: unknown[];
}

/** A form tab. */
export interface TabDoc { label: string; label_ar?: string; lazy?: boolean; sections: SectionDoc[] }

/** A form document. */
export interface FormDoc {
  entity: string;
  form_kind?: string;
  sections?: SectionDoc[];
  tabs?: TabDoc[];
  targeting?: unknown;
}

export type DesignNodeType = 'form' | 'tab' | 'section' | 'field' | 'related';

/** One part of the form in the designer. */
export interface DesignNode extends Record<string, unknown> {
  type: DesignNodeType;
  props?: Record<string, unknown>;
  /** The catalogue key its name came from (forms of packs), and the words it stood for. */
  key?: string;
  said?: string;
  /** A field's attribute id. */
  attribute?: string;
  /** A list's record type id, and the lookup it follows. */
  entity?: string;
  via?: string;
  /** A list that is a table on the form, kept as it is. */
  table?: TableDoc;
  lazy?: boolean;
  /** A section's embedded components, kept as they are. */
  components?: unknown[];
  children?: DesignNode[];
}

/** What the canvas edits: the tree under `/root`. */
export interface DesignDoc { root: DesignNode }

/** Most fields a form shows before it is flagged as slow. */
export const FIELD_BUDGET = 150;
/** Most related lists before it is flagged as slow. */
export const RELATED_BUDGET = 8;
/** The record form lays out at most this many columns. */
export const MOST_COLUMNS = 3;

type Say = (key: string) => string;

/** The name of a part as `props` and, for a catalogue key, the key it came from. */
function named(part: { label?: string; label_ar?: string }, say: Say): Pick<DesignNode, 'key' | 'said'> & { props: Record<string, unknown> } {
  const label = part.label ?? '';
  if (!isLabelKey(label)) return { props: { label, label_ar: part.label_ar ?? '' } };
  const said = say(label);
  return { key: label, said, props: { label: said, label_ar: part.label_ar ?? '' } };
}

function listNode(list: RelatedDoc, say: Say): DesignNode {
  const { entity, via, fields, editable, totals } = list;
  return { type: 'related', entity, ...(via ? { via } : {}), ...(fields ? { table: { fields, editable, totals } } : {}), ...named(list, say) };
}

function sectionNode(section: SectionDoc, say: Say): DesignNode {
  const { props, ...from } = named(section, say);
  const node: DesignNode = {
    type: 'section',
    ...from,
    props: { ...props, columns: columnsOf(section.columns), when: section.visible_when ?? 'always', folded: !!section.folded },
    children: [
      ...(section.fields ?? []).map(attribute => ({ type: 'field' as const, attribute })),
      ...(section.related ?? []).map(list => listNode(list, say)),
    ],
  };
  if (section.components?.length) node.components = section.components;
  return node;
}

/** The tree of a form document; `say` puts a catalogue key into words. */
export function toDesign(doc: FormDoc, say: Say = key => key): DesignDoc {
  const children: DesignNode[] = doc.tabs?.length
    ? doc.tabs.map(tab => ({
      type: 'tab' as const, ...named(tab, say), ...(tab.lazy === undefined ? {} : { lazy: tab.lazy }),
      children: tab.sections.map(section => sectionNode(section, say)),
    }))
    : (doc.sections ?? []).map(section => sectionNode(section, say));
  return { root: { type: 'form', children } };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function columnsOf(value: unknown): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, MOST_COLUMNS) : 1;
}

/** A name as the document keeps it: the key it came from while nobody has changed the words. */
function nameOf(node: DesignNode): { label: string; label_ar?: string } {
  const label = text(node.props?.['label']);
  const arabic = text(node.props?.['label_ar']);
  return { label: node.key && label === node.said ? node.key : label, ...(arabic ? { label_ar: arabic } : {}) };
}

function listDoc(node: DesignNode): RelatedDoc {
  const { label, ...arabic } = nameOf(node);
  const { fields, editable, totals } = node.table ?? {};
  return {
    entity: node.entity ?? '', ...(node.via ? { via: node.via } : {}), ...(label ? { label } : {}), ...arabic,
    ...(fields ? { fields } : {}), ...(editable ? { editable } : {}), ...(totals ? { totals } : {}),
  };
}

function sectionDoc(node: DesignNode): SectionDoc {
  const parts = node.children ?? [];
  const columns = columnsOf(node.props?.['columns']);
  const lists = parts.filter(part => part.type === 'related').map(listDoc);
  return {
    ...nameOf(node),
    fields: parts.flatMap(part => (part.type === 'field' && part.attribute ? [part.attribute] : [])),
    ...(columns === 1 ? {} : { columns }),
    ...(node.props?.['when'] === 'any_filled' ? { visible_when: 'any_filled' as const } : {}),
    ...(node.props?.['folded'] ? { folded: true } : {}),
    ...(lists.length ? { related: lists } : {}),
    ...(node.components?.length ? { components: node.components } : {}),
  };
}

/** The form document the tree describes, on `base` (its record type, kind and targeting kept). */
export function fromDesign(design: DesignDoc, base: FormDoc): FormDoc {
  const parts = design.root.children ?? [];
  const doc: FormDoc = { ...base };
  delete doc.tabs;
  delete doc.sections;
  if (parts.some(part => part.type === 'tab')) {
    doc.tabs = parts.map(tab => ({
      ...nameOf(tab), ...(tab.lazy === undefined ? {} : { lazy: tab.lazy }), sections: (tab.children ?? []).map(sectionDoc),
    }));
  } else {
    doc.sections = parts.map(sectionDoc);
  }
  return doc;
}

/** Whether `child` may sit in `parent`: a form holds tabs or sections, a tab sections, a section fields and lists. */
export function fits(child: CanvasNode, parent: CanvasNode): boolean {
  const inside = parent['children'] as DesignNode[] | undefined;
  switch (parent['type']) {
    case 'form': return child['type'] === (inside?.some(part => part.type === 'tab') ? 'tab' : 'section');
    case 'tab': return child['type'] === 'section';
    case 'section': return child['type'] === 'field' || child['type'] === 'related';
    default: return false;
  }
}

/** The ids of every field on the form. */
export function placedFields(design: DesignDoc): Set<string> {
  const ids = new Set<string>();
  walk(design, part => { if (part.type === 'field' && part.attribute) ids.add(part.attribute); });
  return ids;
}

/** Something to look at before publishing; an `error` keeps the server from taking the form. */
export interface FormCheck {
  level: 'error' | 'warning';
  key: 'tabName' | 'sectionName' | 'fieldGone' | 'fieldTwice' | 'listGone' | 'emptySection' | 'missing' | 'manyFields' | 'manyLists';
  args: Record<string, string | number>;
  /** The part it is about; `null` for the form as a whole. */
  path: string | null;
}

/** What the record type has: its fields by id, and the lookups that point at it. */
export interface FormFacts {
  fields: ReadonlyMap<string, { name: string; required: boolean }>;
  /** The ids of the lookups a list can follow, and of the record types they are on. */
  links: ReadonlySet<string>;
  /** Whether records are filled in on this form, so that a required field belongs on it. */
  filled: boolean;
}

/** What to fix or look at, in the order the form reads. */
export function checkForm(design: DesignDoc, facts: FormFacts): FormCheck[] {
  const out: FormCheck[] = [];
  const seen = new Set<string>();
  let fields = 0;
  let lists = 0;
  walk(design, (part, path, index) => {
    const add = (level: FormCheck['level'], key: FormCheck['key'], args: FormCheck['args'] = {}): void => {
      out.push({ level, key, args, path });
    };
    const name = text(part.props?.['label']);
    if (part.type === 'tab' && !name) add('error', 'tabName', { n: index + 1 });
    if (part.type === 'section') {
      if (!name) add('error', 'sectionName', { n: index + 1 });
      else if (!part.children?.length && !part.components?.length) add('warning', 'emptySection', { name });
    }
    if (part.type === 'field') {
      const id = part.attribute ?? '';
      const field = facts.fields.get(id);
      fields++;
      if (!field) add('error', 'fieldGone');
      else if (seen.has(id)) add('error', 'fieldTwice', { name: field.name });
      seen.add(id);
    }
    if (part.type === 'related') {
      lists++;
      if (!facts.links.has(part.via ?? part.entity ?? '')) add('error', 'listGone', { name });
    }
  });
  const missing = facts.filled ? [...facts.fields].filter(([id, field]) => field.required && !seen.has(id)).map(([, field]) => field.name) : [];
  if (missing.length) out.push({ level: 'warning', key: 'missing', args: { count: missing.length, names: missing.join(', ') }, path: null });
  if (fields > FIELD_BUDGET) out.push({ level: 'warning', key: 'manyFields', args: { n: fields, most: FIELD_BUDGET }, path: null });
  if (lists > RELATED_BUDGET) out.push({ level: 'warning', key: 'manyLists', args: { n: lists, most: RELATED_BUDGET }, path: null });
  return out;
}

/** Every part under the form, with its place in the tree. */
function walk(design: DesignDoc, visit: (part: DesignNode, path: string, index: number) => void): void {
  const into = (parts: readonly DesignNode[] | undefined, at: string): void => (parts ?? []).forEach((part, index) => {
    const path = `${at}/children/${index}`;
    visit(part, path, index);
    into(part.children, path);
  });
  into(design.root.children, '/root');
}
