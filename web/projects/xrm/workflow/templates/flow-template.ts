/** One thing a template asks for before it can become a flow (`attome_model::kinds::flow_template`). */
export interface TemplateParameter {
  name: string;
  type: 'entity' | 'attribute' | 'user' | 'users' | 'text' | 'number';
  /** The parameter that names the record type of a field. */
  of?: string;
  label_en?: string;
  label_ar?: string;
  default?: unknown;
}

export interface FlowTemplate {
  id: string;
  name: string;
  description_en?: string;
  description_ar?: string;
  parameters?: readonly TemplateParameter[];
  graph?: unknown;
}

/** How a parameter is asked for: some texts are really the id of a record. */
export type Asked =
  | { as: 'entity' | 'user' | 'users' | 'text' | 'number' | 'seconds' }
  | { as: 'attribute'; of: string | null }
  | { as: 'record'; entity: string };

/** Settings of a step that hold a record's id, with the record type it is of. */
const RECORDS: Record<string, string> = { design_id: 'marketing_email_design' };

/** The settings a parameter fills by itself, anywhere in a template's steps. Pure. */
export function placesOf(name: string, graph: unknown): string[] {
  if (Array.isArray(graph)) return graph.flatMap(one => placesOf(name, one));
  if (typeof graph !== 'object' || graph === null) return [];
  return Object.entries(graph).flatMap(([key, value]) => (typeof value === 'string' && value.replace(/\s/g, '') === `{{${name}}}` ? [key] : placesOf(name, value)));
}

/** What to ask for a parameter. Pure. */
export function askedAs(one: TemplateParameter, template: FlowTemplate): Asked {
  const places = placesOf(one.name, template.graph);
  switch (one.type) {
    case 'attribute': return { as: 'attribute', of: one.of ?? template.parameters?.find(other => other.type === 'entity')?.name ?? null };
    case 'number': return { as: places.includes('delay_seconds') ? 'seconds' : 'number' };
    case 'text': {
      const record = places.map(place => RECORDS[place]).find(Boolean);
      return record ? { as: 'record', entity: record } : { as: 'text' };
    }
    default: return { as: one.type };
  }
}

/** What stands in the fields when a template is opened. Pure. */
export function startValues(template: FlowTemplate): Record<string, unknown> {
  return Object.fromEntries((template.parameters ?? []).filter(one => one.default !== undefined && one.default !== null).map(one => [one.name, one.default]));
}

/** Whether nothing was given. Pure. */
export function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length);
}
