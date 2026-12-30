import type { Tone } from '@attome/base/ui';
import { type BackupStatus, backupLate } from '@attome/xrm/core/admin/data';

/** What the server says about the deployment's health; null where it did not answer or this person may not ask. */
export interface HealthFacts {
  backup: BackupStatus | null;
  /** Jobs that failed for good. */
  failedJobs: number;
  /** Outside services and parts that do not answer, by name. */
  silent: readonly string[];
  /** Changes of an upgrade that met a change made here. */
  conflicts: number;
}

/** The parts of a deployment that are asked how they are. */
export type HealthCheck = 'backup' | 'jobs' | 'connections' | 'upgrades';

/** One thing an administrator should look at, and the page to do it on. */
export interface AttentionLine {
  id: 'backupOff' | 'backupLate' | 'drillFailed' | 'failedJobs' | 'silent' | 'conflicts';
  params: { count: number; names?: string };
  route: string;
  icon: string;
  tone: Tone;
}

/** What needs attention, the most serious first; empty when all is well. */
export function attention(facts: HealthFacts, now = Date.now()): AttentionLine[] {
  const lines: AttentionLine[] = [];
  const add = (id: AttentionLine['id'], tone: Tone, icon: string, route: string, params: AttentionLine['params'] = { count: 1 }): void => {
    lines.push({ id, tone, icon: `las ${icon}`, route, params });
  };
  const { backup } = facts;
  // A deployment whose database is backed up elsewhere runs none of its own.
  if (backup?.runs_here) {
    if (!backup.enabled) add('backupOff', 'danger', 'la-database', '/xrm/admin/license/usage');
    else if (backupLate(backup, now)) add('backupLate', 'danger', 'la-database', '/xrm/admin/license/usage');
    if (backup.last_drill && !backup.last_drill.passed) add('drillFailed', 'danger', 'la-history', '/xrm/admin/license/usage');
  }
  if (facts.silent.length) add('silent', 'danger', 'la-plug', '/xrm/admin/dependencies', { count: facts.silent.length, names: facts.silent.join(', ') });
  if (facts.failedJobs) add('failedJobs', 'warning', 'la-exclamation-triangle', '/xrm/admin/jobs/failed', { count: facts.failedJobs });
  if (facts.conflicts) add('conflicts', 'warning', 'la-code-branch', '/xrm/admin/metadata-conflicts', { count: facts.conflicts });
  return lines;
}
