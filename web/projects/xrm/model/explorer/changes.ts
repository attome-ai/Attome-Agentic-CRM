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
