import type { ApiComponents } from '@attome/base';

/** The daily backup as the server reports it, with the newest restore test. */
export type BackupStatus = Omit<ApiComponents['schemas']['BackupStatus'], 'last_drill'> & {
  last_drill?: { at: string; archive: string; seconds: number; passed: boolean; detail: string } | null;
};

/** One backup a day, and half a day to make it: an older newest one is late. */
export const BACKUP_LATE_HOURS = 36;

/** Whether the newest backup is too old, or there is none. */
export function backupLate(status: BackupStatus, now = Date.now()): boolean {
  const taken = Date.parse(status.latest?.taken_at ?? '');
  return !(now - taken <= BACKUP_LATE_HOURS * 3_600_000);
}
