import type { PatchOp } from '../model.service';

/** How much of a value a change shows. */
const SHOWN = 160;

/** What one change did, `add` as `added`; an operation nobody knows is a change. Pure. */
export function changeWord(op: string): 'added' | 'removed' | 'changed' | 'moved' {
  if (op === 'add') return 'added';
  if (op === 'remove') return 'removed';
  return op === 'move' ? 'moved' : 'changed';
}

/** The start of what a change writes, on one line; empty when it writes nothing. Pure. */
export function changeValue({ value }: PatchOp): string {
  if (value === undefined || value === null) return '';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text;
}

/** Where a definition is edited, when it has a page of its own. Pure. */
export function editorOf(kind: string, id: string): string | null {
  switch (kind) {
    case 'option_set': return `/xrm/model/option-sets?id=${id}`;
    case 'dependency': return `/xrm/model/dependencies?id=${id}`;
    case 'navigation': return `/xrm/admin/apps/${id}/design`;
    case 'form': return `/xrm/admin/forms/${id}/design`;
    case 'page': return `/xrm/admin/pages/${id}/design`;
    case 'agent': return '/xrm/model/agents';
    case 'prompt_override': return '/xrm/model/prompts';
    case 'flow_template': return '/xrm/admin/workflow/templates';
    case 'entity_settings': return '/xrm/admin/entity-settings';
    default: return null;
  }
}
