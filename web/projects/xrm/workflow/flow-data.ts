import type { GraphDoc, GraphDocNode } from '@attome/xrm/canvas';

const CHANGES = ['create', 'update', 'delete', 'restore', 'merge'];
const OF_CHANGE = ['record_id', 'operation', 'changed_attributes', 'entity_logicalname'];
/** What the platform's own steps of apps hand on that a later step can decide by. */
const OF_APPS: Readonly<Record<string, readonly string[]>> = { 'marketing.engagement': ['engaged'], 'marketing.split': ['branch'] };

/** The top names of a mapping's targets. */
const targetsOf = (config: GraphDocNode['config']): string[] => [...new Set(Object.keys((config?.['mapping'] ?? {}) as object).map(name => name.split('.')[0]))].filter(Boolean);

/**
 * The names in what a step hands on, as far as they are known before it runs:
 * what a person can choose from where a later step looks at a value. A step
 * that only decides or splits passes on what came in. Pure.
 */
export function handsOn(doc: GraphDoc, id: string, port = '', seen: ReadonlySet<string> = new Set()): string[] {
  const node = doc.nodes.find(one => one.id === id);
  if (!node || seen.has(id)) return [];
  const config = node.config ?? {};
  switch (node.type) {
    case 'trigger':
      if (CHANGES.includes(String(config['trigger_type']))) return OF_CHANGE;
      return config['trigger_type'] === 'schedule' ? ['slot_at', ...(config['for_each_record_of'] ? ['record_id'] : [])] : [];
    case 'create_record': case 'update_record': case 'restore_record': case 'assign': return ['id'];
    case 'duplicate_check': return ['id', 'matches', 'hidden'];
    case 'wait_for_event': return port === 'timeout' ? ['timed_out'] : ['record_id', 'operation', 'entity_logicalname'];
    case 'map': return config['each'] ? [] : targetsOf(config);
    case 'route': return ['route'];
    case 'webhook': case 'sub_workflow': return ['status'];
    case 'module_step': return [...OF_APPS[String(config['handler'])] ?? []];
    case 'condition': case 'split': case 'join': return comesIn(doc, id, undefined, new Set([...seen, id]));
    default: return [];
  }
}

/** The names in what comes into a step, at one of its ways in or at the only one. Several lines into one place arrive as a list, without names. Pure. */
export function comesIn(doc: GraphDoc, id: string, port?: string, seen?: ReadonlySet<string>): string[] {
  const lines = doc.edges.filter(edge => edge.to_node === id && (!port || edge.to_port === port));
  return lines.length === 1 ? handsOn(doc, lines[0].from_node, lines[0].from_port, seen) : [];
}

/** The way in whose names a step's own settings speak of. */
const READ_AT: Readonly<Record<string, string>> = { condition: 'value', map: 'in', wait: 'in', wait_for_event: 'in', send_notification: 'variables' };

/** The names that a step's settings can look at. Pure. */
export function seenBy(doc: GraphDoc, id: string): string[] {
  const port = READ_AT[doc.nodes.find(node => node.id === id)?.type ?? ''];
  return port ? comesIn(doc, id, port) : [];
}

/** Every step that runs before one. Pure. */
export function stepsBefore({ edges }: GraphDoc, id: string): ReadonlySet<string> {
  const before = new Set<string>();
  const next = [id];
  while (next.length) {
    const to = next.pop();
    for (const { from_node, to_node } of edges) if (to_node === to && !before.has(from_node)) { before.add(from_node); next.push(from_node); }
  }
  return before;
}

/** The record type whose fields a step's values are for, when it leads into one that writes a record. Pure. */
export function writesInto(doc: GraphDoc, id: string): string | null {
  const next = doc.edges.filter(edge => edge.from_node === id && edge.to_port === 'data').map(edge => doc.nodes.find(node => node.id === edge.to_node)?.config?.['entity']);
  return next.find((type): type is string => typeof type === 'string' && !!type) ?? null;
}

/** The record type a flow starts on. Pure. */
export function startsOn(doc: GraphDoc): string | null {
  const type = doc.nodes.find(node => node.type === 'trigger' && CHANGES.includes(String(node.config?.['trigger_type'])))?.config?.['entity_logicalname'];
  return typeof type === 'string' && type ? type : null;
}

/** `/address/city` as people write it, `address.city`, and back. Pure. */
export const nameOfPointer = (pointer: string): string => pointer.split('/').slice(1).map(part => part.replace(/~1/g, '/').replace(/~0/g, '~')).join('.');
export const pointerOfName = (name: string): string => (name.trim() ? `/${name.trim().split('.').map(part => part.replace(/~/g, '~0').replace(/\//g, '~1')).join('/')}` : '');
