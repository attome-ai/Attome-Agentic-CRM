/**
 * A12-T5: a published metadata form's render plan (`GET
 * /api/v1/model/forms/{id}/plan`) as `PlanFormComponent` lays it out, and the
 * pure helpers that do it. The shapes repeat `@attome/xrm/model`'s
 * `FormPlan` (the server's `FormPlan`), so this entry does not load the model
 * designer to open a record.
 */

/** One field of a plan section. */
export interface PlanField {
  /** The attribute's logical name: the key of its value in a record. */
  attribute: string;
  /** An AI attribute: `record.ai_field` can suggest its value (N11-T1). */
  ai?: boolean;
}

/** What a tab, a section or a list is called. */
export interface Labelled {
  label: string;
  /** Its name in Arabic; absent when `label` serves both. */
  label_ar?: string;
}

/** A list of the records that point at the one on the form. */
export interface PlanRelated extends Partial<Labelled> {
  /** The listed records' type, by its API name. */
  entity: string;
  /** The field of theirs that holds the form's record. */
  via: string;
  /** The fields that are its columns: with them it is a table on the form, the lines of a quote. */
  fields?: string[];
  /** This person types in that table, and it is saved with the record. */
  editable?: boolean;
  /** The record's own fields that stand under the table: what its lines come to. */
  totals?: string[];
  // Without a label it is called what the record type is called.
}

/** One section of a plan. */
export interface PlanSection extends Labelled {
  /** The columns its fields are laid out in, 1 to 4. */
  columns?: number;
  /** D24-T11: `any_filled`: shown only while one of its fields has a value. */
  visible_when?: 'any_filled';
  /** Its name alone shows until somebody opens it. */
  folded?: boolean;
  fields: PlanField[];
  /** The lists under its fields. */
  related?: PlanRelated[];
}

/** One tab of a plan: the next `sections` of its sections. */
export interface PlanTab extends Labelled {
  sections: number;
}

/** A form's render plan. */
export interface FormPlanShape {
  id: string;
  name: string;
  entity: string;
  form_kind?: string;
  sections: PlanSection[];
  /** Absent for a form without tabs. */
  tabs?: PlanTab[];
}

/** A tab as the form shows it. */
export interface LaidOutTab {
  /** The base form's tab id: `plan-0`, `plan-1`, … */
  id: string;
  label: string;
  sections: PlanSection[];
}

/** A label that names a catalog key (`xrmForm.tabs.details`), as pack forms write them. Pure. */
export function isLabelKey(label: string): boolean {
  return /^[a-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(label);
}

/** What `named` is called in `lang`; `translate` reads a catalog key. Pure. */
export function labelIn(named: Partial<Labelled>, lang: string, translate: (key: string) => string): string {
  const label = lang === 'ar' && named.label_ar?.trim() ? named.label_ar : named.label ?? '';
  return isLabelKey(label) ? translate(label) : label;
}

/** What the first tab is called: it holds the details, and what else is worth knowing stands beside them. */
const OVERVIEW: Labelled = { label: 'xrmForm.tabs.overview' };

/**
 * The plan's tabs, each with its sections; a plan without tabs is one
 * "Overview" tab holding every section, and so is a tab the plan calls
 * "Details". `label` says what a tab is called. Pure.
 */
export function layOut(plan: FormPlanShape, label: (named: Labelled) => string): LaidOutTab[] {
  const tabs = plan.tabs ?? [];
  if (!tabs.length) {
    return [{ id: 'plan-0', label: label(OVERVIEW), sections: plan.sections }];
  }
  const out: LaidOutTab[] = [];
  let next = 0;
  tabs.forEach((tab, index) => {
    out.push({ id: `plan-${index}`, label: label(tab.label === 'xrmForm.tabs.details' ? OVERVIEW : tab), sections: plan.sections.slice(next, next + tab.sections) });
    next += tab.sections;
  });
  return out;
}

/** What the default form reads of a schema field. */
export interface DefaultFormField {
  name: string;
  field_type: string;
  sort_order: number;
  is_required: boolean;
}

/** Field types that need the form's full width. */
const WIDE_TYPES: ReadonlySet<string> = new Set(['rich_text', 'json', 'file', 'image']);

/**
 * The form of an entity that has neither a published form nor one in code:
 * every field the person's schema has, the name first, then the required
 * fields, then the rest in the entity's own order; fields that need the full
 * width come last in their own section. The schema already leaves out what
 * the person may not read. Pure.
 */
export function defaultPlan(entity: string, fields: readonly DefaultFormField[]): FormPlanShape {
  const rank = (f: DefaultFormField): number => f.name === 'name' ? 0 : f.is_required ? 1 : 2;
  const ordered = [...fields].sort((a, b) => rank(a) - rank(b) || a.sort_order - b.sort_order);
  const pick = (wide: boolean): PlanField[] => ordered
    .filter(f => WIDE_TYPES.has(f.field_type) === wide)
    .map(f => ({ attribute: f.name }));
  const sections: PlanSection[] = [
    { label: 'xrmForm.tabs.details', columns: 2, fields: pick(false) },
    { label: 'xrmForm.moreDetails', columns: 1, fields: pick(true) },
  ];
  return { id: '', name: entity, entity, sections: sections.filter(s => s.fields.length > 0) };
}

/** The grid class for a section's columns: one column stacks, four lay out as three. Pure. */
export function gridClass(columns: number | undefined): string {
  if (columns === 2) return 'xf-grid-2';
  if (columns !== undefined && columns >= 3) return 'xf-grid-3';
  return '';
}

/** Whether a form value counts as filled: not null, not blank, not an empty list. Pure. */
export function isFilled(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/** Whether a section shows for `values`: always, or (`any_filled`) while one of its fields has a value;
 * a section of lists alone has no field to wait for. Pure. */
export function sectionShown(section: PlanSection, values: Readonly<Record<string, unknown>>): boolean {
  if (section.visible_when !== 'any_filled' || !section.fields.length) return true;
  return section.fields.some(field => isFilled(values[field.attribute]));
}

// ── A12-T4: extension hooks ─────────────────────────────────────────────────

/** A form event an extension can answer. */
export type FormHookEvent = 'load' | 'change' | 'before_save';

/** What the extensions answered (`POST /api/v1/{entity}/form-hooks`). */
export interface FormHookAnswer {
  changes: Record<string, unknown>;
  rejection: string | null;
  rejection_translations: Record<string, string>;
  events: FormHookEvent[];
}

/** How long a typing pause is before `change` is sent. */
export const CHANGE_DEBOUNCE_MS = 400;

/** The refusal in the person's language when the extension wrote one, else its English text. Pure. */
export function rejectionText(answer: FormHookAnswer, lang: string): string | null {
  if (!answer.rejection) return null;
  return answer.rejection_translations[lang] ?? answer.rejection;
}
