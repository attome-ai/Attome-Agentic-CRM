import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { ConflictDialogComponent } from './conflict-dialog.component';
import { SyncErrorsPanelComponent } from './sync-errors-panel.component';
import { SyncProblem, SyncService } from './sync.service';

/**
 * B18-T14: what a sync could not apply, shown to the person. The first
 * conflict opens in the conflict dialog (B18-T9): a resolution is queued
 * against the server's version and synced at once; dismissing it drops the
 * offline change and keeps the server's. Refused changes are listed with a
 * link to the record (`SyncErrorsPanelComponent`). Renders nothing while
 * every change applied.
 */
@Component({
  selector: 'xrm-offline-problems',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConflictDialogComponent, SyncErrorsPanelComponent],
  template: `
    @if (conflict(); as problem) {
      <xrm-offline-conflict-dialog [problem]="problem" (resolved)="resolved(problem)" (cancelled)="sync.dismiss(problem)" />
    }
    @if (sync.problems().length) {
      <xrm-offline-sync-errors [problems]="sync.problems()" (dismissed)="sync.dismiss($event)" />
    }
  `,
})
export class SyncProblemsComponent {
  readonly sync = inject(SyncService);

  /** The first conflict waiting for the person. */
  readonly conflict = computed(() => this.sync.problems().find(p => p.result.status === 'conflict') ?? null);

  resolved(problem: SyncProblem): void {
    this.sync.dismiss(problem);
    void this.sync.sync();
  }
}
