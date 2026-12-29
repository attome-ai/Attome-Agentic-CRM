import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ReactiveFormsModule } from '@angular/forms';
import { LocalFormat, TranslatePipe, type ApiError } from '@attome/base';
import {
  FieldInputComponent, XrmBaseFormComponent, EngineFormBase, XrmTabDirective, recordTabDefs,
} from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';
import { ReportRunService, ReportRunStatus, isTerminalRun } from '../../services/report-run.service';

/** The runner's visible state: idle, in flight, or one of the three outcomes. */
export type ReportRunState = 'idle' | 'running' | 'completed' | 'failed' | 'timeout';

/** The form of a report: what it shows and how, and "Run report", which makes its file. */
@Component({
  selector:   'attome-report-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, TranslatePipe, XrmBaseFormComponent, XrmTabDirective, FieldInputComponent],
  templateUrl: './report-form.component.html',
})
export class ReportFormComponent extends EngineFormBase {
  private readonly runs       = inject(ReportRunService);
  private readonly runDestroy = inject(DestroyRef);
  private readonly format     = inject(LocalFormat);

  // ── U16 (M25) — Run → poll → download ────────────────────────────────────
  readonly runState = signal<ReportRunState>('idle');
  readonly lastRun  = signal<ReportRunStatus | null>(null);
  readonly runError = signal<string | null>(null);
  protected readonly rows = computed(() => this.format.number(this.lastRun()?.row_count ?? 0));

  /**
   * Runs the **saved** report definition (the server reads format, query and
   * parameters from the record), so it is offered only on a saved,
   * unmodified record — running while the form holds unsaved edits would
   * silently run the previous definition.
   */
  runReport(): void {
    const id = this.id();
    if (!id || this.runState() === 'running' || this.dirty()) return;
    this.runState.set('running');
    this.lastRun.set(null);
    this.runError.set(null);
    this.runs.runAndWait(id).pipe(takeUntilDestroyed(this.runDestroy)).subscribe({
      next: run => {
        this.lastRun.set(run);
        if (!isTerminalRun(run)) { this.runState.set('timeout'); return; }
        if (run.status === 'failed') {
          this.runState.set('failed');
          this.runError.set(run.error ?? null);
          return;
        }
        this.runState.set('completed');
        // A popup blocker may refuse this (it is no longer inside the click's
        // user gesture); the template's download link is the fallback.
        if (run.download_url) window.open(run.download_url, '_blank', 'noopener');
      },
      error: (e: ApiError) => {
        this.runState.set('failed');
        this.runError.set(this.lang.errorText(e));
      },
    });
  }

  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'details', label: this.lang.translate('xrmForm.tabs.overview'), icon: 'las la-list-alt' },
      // D-773: the platform record tabs, rendered by <xrm-base-form>.
      ...recordTabDefs(this.name(), key => this.lang.translate(key)),
    ];
  }
}
