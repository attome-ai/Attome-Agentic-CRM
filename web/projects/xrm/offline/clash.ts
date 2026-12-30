import type { VersionConflictState } from '@attome/base';
import type { ConflictChoices } from '@attome/xrm/core/entity/kit';
import type { NewOp } from './offline-queue.service';
import type { SyncProblem } from './sync.service';

/** What somebody else saved meanwhile in the fields a change touches, as the dialog takes it. Pure. */
export function clashOf({ result }: SyncProblem): VersionConflictState {
  const theirs = Object.entries(result.server_values ?? {}).sort(([a], [b]) => a.localeCompare(b));
  return {
    currentVersion: result.row_version ?? 0,
    lastChangedBy: null,
    lastChangedAt: null,
    hiddenChanges: 0,
    changedAttributes: theirs.map(([name, value]) => ({ name, their_value: value as string | null, changed_by: null, changed_at: null })),
  };
}

/**
 * The change that settles a clash: all that was changed offline, with the
 * chosen side in each field that clashed, against the version the server has
 * now, so it applies as it is. Pure.
 */
export function settled({ op, result }: SyncProblem, choices: ConflictChoices): NewOp {
  const theirs = result.server_values ?? {};
  const taken = Object.entries(theirs).filter(([name]) => choices[name] !== 'mine');
  return {
    kind: 'update',
    entity: op.entity,
    id: op.id,
    base_row_version: result.row_version,
    changed: { ...op.changed, ...Object.fromEntries(taken) },
    base_values: { ...op.base_values, ...theirs },
  };
}
