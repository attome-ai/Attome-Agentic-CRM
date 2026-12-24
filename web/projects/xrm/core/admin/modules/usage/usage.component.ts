import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { CopyComponent, MessageComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

/** `license_admin::UsageResponse`. */
export interface Usage {
  modules_on: string[];
  users_active: number;
  users_signed_in_30d: number;
  contract_reference: string | null;
}

/** `settings_admin::BackupStatus`. */
export interface BackupStatus {
  enabled: boolean;
  runs_here: boolean;
  files: boolean;
  dir: string;
  keep: number;
  hour: number;
  same_disk: boolean;
  archives: number;
  latest: { name: string; taken_at: string | null; size_bytes: number; files: number | null } | null;
  /** The newest restore drill (U6-T3). */
  last_drill?: { at: string; archive: string; seconds: number; passed: boolean; detail: string } | null;
}

/** A backup older than this is reported as late. */
export const BACKUP_LATE_HOURS = 36;

/** What needs somebody's attention, the gravest first; empty when all is well. */
export function backupTrouble(backup: BackupStatus, now = Date.now()): ('off' | 'none' | 'late' | 'sameDisk')[] {
  if (!backup.runs_here) return [];
  if (!backup.enabled) return ['off'];
  const taken = backup.latest?.taken_at ? Date.parse(backup.latest.taken_at) : NaN;
  const late = !backup.latest ? 'none' as const : !(now - taken <= BACKUP_LATE_HOURS * 3_600_000) ? 'late' as const : null;
  return [...(late ? [late] : []), ...(backup.same_disk ? ['sameDisk' as const] : [])];
}

/** U11-T1, U6-T1: how many people use this deployment, its backups and the modules it runs. */
@Component({
  selector: 'xrm-usage',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CopyComponent, MessageComponent, PageHeaderComponent, StatusComponent, TranslatePipe],
  templateUrl: './usage.component.html',
})
export class UsageComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  protected readonly turn = signal(1);
  protected readonly usage = answerTo(() => this.turn(), () => this.sdk.get<Usage>('/api/v1/admin/usage'));
  protected readonly backup = answerTo(() => this.turn(), () => this.sdk.get<BackupStatus>('/api/v1/admin/backup'));
  protected readonly trouble = computed(() => {
    const backup = this.backup.value();
    return backup ? backupTrouble(backup) : [];
  });
  protected readonly modules = computed(() => (this.usage.value()?.modules_on ?? [])
    .map(name => this.lang.translate(`moduleName.${name}`))
    .sort((a, b) => a.localeCompare(b, this.lang.current())));

  /** The hour the server makes its backup at, by the server's own clock. */
  protected hour(hour: number): string { return `${String(hour).padStart(2, '0')}:00`; }
}
