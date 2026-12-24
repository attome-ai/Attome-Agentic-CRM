import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, linkedSignal, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, ModalComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { ExtensionAdminService, type ExtensionLogLine, type ExtensionRun, type ExtensionVersion, type RunTailSource } from '../data/services/extension-admin.service';

/** The most runs listed at once. */
const MOST = 200;

/** The lines a run wrote; anything not shaped as a line is left out. Pure. */
export function linesOf(run: ExtensionRun): ExtensionLogLine[] {
  const logs = run.logs as unknown;
  return (Array.isArray(logs) ? logs : []).filter((line): line is ExtensionLogLine =>
    typeof line === 'object' && line !== null && typeof line.level === 'string' && typeof line.message === 'string');
}

/**
 * AE2-T4: the extensions of this deployment, each as its newest version, and
 * the runs of the chosen one: when, how long, what it used and how it ended,
 * with what it wrote and, for a failed one, the place in its source where it
 * stopped. "Follow" puts each new run at the top as it happens
 * (`GET …/runs/live`). What a run wrote arrives with secrets masked and is
 * shown as text, never as HTML.
 */
@Component({
  selector: 'xrm-extensions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'extensionsAdmin.title' | translate" [lead]="'extensionsAdmin.intro' | translate" />
      <base-data-table rowKey="name" testId="extensions" [columns]="columns()" [rows]="extensions()" [error]="versions.error()" [selected]="chosen()"
                       [label]="'extensionsAdmin.title' | translate" [emptyHeading]="'extensionsAdmin.empty' | translate" [emptyText]="'extensionsAdmin.emptyText' | translate" (retry)="again()">
        <ng-template [baseRowActions]="extensions()" let-row>
          <button type="button" class="btn btn-sm" [attr.data-runs]="row.name" [attr.aria-pressed]="chosen() === row.name" (click)="choose(row.name)">{{ 'extensionsAdmin.showRuns' | translate }}</button>
        </ng-template>
      </base-data-table>

      @if (chosen(); as name) {
        <div class="section-header">
          <h2>{{ 'extensionsAdmin.runsOf' | translate: { name } }}</h2>
          <button type="button" class="btn" data-testid="follow" [attr.aria-pressed]="live()" (click)="follow()">
            <i [class]="live() ? 'las la-pause' : 'las la-play'" aria-hidden="true"></i>{{ (live() ? 'extensionsAdmin.stopFollowing' : 'extensionsAdmin.followLive') | translate }}
          </button>
        </div>
        @if (live()) { <p class="notice" data-tone="info" role="status"><i class="las la-info-circle" aria-hidden="true"></i>{{ 'extensionsAdmin.following' | translate }}</p> }
        <base-data-table testId="extension-runs" [columns]="runColumns()" [rows]="runs()" [error]="found.error()" [selected]="open()?.id"
                         [label]="'extensionsAdmin.runsOf' | translate: { name }" [emptyHeading]="'extensionsAdmin.noRuns' | translate" (retry)="again()">
          <ng-template [baseRowActions]="runs()" let-row>
            <button type="button" class="btn btn-sm" [attr.data-run]="row.id" (click)="open.set(row)">{{ 'extensionsAdmin.logs' | translate }}</button>
          </ng-template>
        </base-data-table>
      }

      <base-modal side wide testId="extension-run" [open]="open() !== null" [heading]="'extensionsAdmin.runOf' | translate: { name: chosen() ?? '' }"
                  [lead]="format.moment(open()?.started_at)" (closed)="open.set(null)">
        @if (open(); as run) {
          <dl class="facts">
            <dt>{{ 'extensionsAdmin.result' | translate }}</dt><dd>{{ resultOf(run) }}</dd>
            <dt>{{ 'extensionsAdmin.version' | translate }}</dt><dd>{{ run.version }}</dd>
            <dt>{{ 'extensionsAdmin.duration' | translate }}</dt><dd>{{ took(run) }}</dd>
            <dt>{{ 'extensionsAdmin.memory' | translate }}</dt><dd data-testid="run-memory">{{ format.bytes(run.memory_peak_bytes || null) || '—' }}</dd>
            <dt>{{ 'extensionsAdmin.fuel' | translate }}</dt><dd>{{ format.number(run.fuel_used) }}</dd>
          </dl>
          @if (run.error) {
            <h3>{{ 'extensionsAdmin.why' | translate }}</h3>
            @if (stopOf(run); as where) { <p data-testid="run-stopped">{{ where }}</p> }
            <pre dir="ltr" data-testid="run-error">{{ run.error }}</pre>
          }
          <h3>{{ 'extensionsAdmin.wrote' | translate }}</h3>
          @if (lines().length) {
            <ol class="timeline" data-testid="run-lines">@for (line of lines(); track $index) { <li><strong>{{ line.level }}</strong>&ngsp;<span dir="auto">{{ line.message }}</span></li> }</ol>
          } @else { <p class="muted">{{ 'extensionsAdmin.noLogs' | translate }}</p> }
        }
      </base-modal>
    </section>
  `,
  styles: 'pre { white-space: pre-wrap; overflow-wrap: anywhere; }',
})
export class ExtensionsComponent {
  private readonly svc = inject(ExtensionAdminService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  private readonly turn = signal(0);
  protected readonly versions = answerTo(() => this.turn() + 1, () => this.svc.versions());
  /** Each extension once, as its newest version (they come newest first). */
  protected readonly extensions = computed(() => {
    const seen = new Set<string>();
    return this.versions.value()?.items.filter(({ name }) => !seen.has(name) && seen.add(name));
  });

  protected readonly chosen = signal<string | null>(null);
  protected readonly found = answerTo(() => { const name = this.chosen(); return name ? { name, turn: this.turn() } : null; }, ({ name }) => this.svc.runs(name));
  /** Its runs, the newest first; following adds to them. */
  protected readonly runs = linkedSignal<readonly ExtensionRun[] | null>(() => (this.found.loading() ? null : this.found.value()?.items ?? null));
  /** The run that is looked at. */
  protected readonly open = signal<ExtensionRun | null>(null);
  protected readonly lines = computed(() => { const run = this.open(); return run ? linesOf(run) : []; });
  protected readonly live = signal(false);
  private tail: RunTailSource | null = null;

  protected readonly columns = computed<DataColumn<ExtensionVersion>[]>(() => [
    { key: 'name', label: this.say('name'), kind: 'code' },
    { key: 'version', label: this.say('version'), kind: 'number' },
    { key: 'status', label: this.say('status'), kind: 'status' },
    { key: 'created_at', label: this.say('since'), kind: 'day', wideOnly: true },
  ]);
  protected readonly runColumns = computed<DataColumn<ExtensionRun>[]>(() => [
    { key: 'started_at', label: this.say('started'), kind: 'moment' },
    { key: 'ok', label: this.say('result'), kind: 'status', choose: this.say('allResults'), value: run => this.resultOf(run), tone: run => (run.ok ? 'good' : 'danger') },
    { key: 'duration_ms', label: this.say('duration'), kind: 'number', written: run => this.took(run) },
    { key: 'memory', label: this.say('memory'), kind: 'number', value: run => run.memory_peak_bytes || null, written: run => this.format.bytes(run.memory_peak_bytes), wideOnly: true },
    { key: 'version', label: this.say('version'), kind: 'number', wideOnly: true },
  ]);

  constructor() { inject(DestroyRef).onDestroy(() => this.stop()); }

  protected again(): void { this.turn.update(turn => turn + 1); }

  protected choose(name: string): void {
    this.stop();
    this.open.set(null);
    this.chosen.set(name);
  }

  protected follow(): void {
    const name = this.chosen();
    if (this.live() || !name) return this.stop();
    this.tail = this.svc.tail(name);
    this.tail.addEventListener('run', ({ data }) => {
      let run: ExtensionRun | null;
      try { run = JSON.parse(data) as ExtensionRun | null; } catch { return; }
      // Only a run has an id; anything else on the line is not for this list.
      if (typeof run?.id !== 'string') return;
      const added = run;
      this.runs.update(runs => [added, ...(runs ?? []).filter(({ id }) => id !== added.id)].slice(0, MOST));
    });
    this.live.set(true);
  }

  private stop(): void {
    this.tail?.close();
    this.tail = null;
    this.live.set(false);
  }

  protected resultOf(run: ExtensionRun): string { return this.say(`${run.ok ? 'ok' : 'failed'}${run.is_test ? 'Test' : ''}`); }

  protected took({ duration_ms }: ExtensionRun): string {
    const long = duration_ms >= 1000;
    return this.format.number(long ? duration_ms / 1000 : duration_ms, { style: 'unit', unit: long ? 'second' : 'millisecond', maximumFractionDigits: 1 });
  }

  /** The place in its source where a failed run stopped. */
  protected stopOf({ error_at: at }: ExtensionRun): string {
    if (!at) return '';
    const [line, column] = [this.format.number(at.line), this.format.number(at.column)];
    return column ? this.say('stoppedAt', { file: at.file, line, column }) : this.say('stoppedAtLine', { file: at.file, line });
  }

  private say(key: string, args?: Record<string, string>): string { return this.lang.translate(`extensionsAdmin.${key}`, args); }
}
