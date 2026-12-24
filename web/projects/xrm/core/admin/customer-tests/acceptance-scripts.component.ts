import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';
import { DataColumn, DataTableComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';

/** One acceptance script as `GET /api/v1/acceptance-scripts` lists it. */
export interface AcceptanceScript {
  id: string;
  name: string;
  description?: string | null;
  steps: string[];
  last_passed?: boolean | null;
  last_run_at?: string | null;
}

interface StepState { passed: boolean | null; note: string }

interface ChecklistRunResult { run_id: string; passed: boolean; failures: string[] }

/**
 * T7-T4 — acceptance scripts for business users: the checklists a builder
 * wrote as customer tests. `?id=` opens one; mark each step passed or failed
 * (with a note on a failure) and record the run; the builder sees it beside
 * the automatic runs. Any signed-in user. Logical CSS only.
 */
@Component({
  selector: 'xrm-acceptance-scripts',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, PageHeaderComponent, RouterLink, RowActionsDirective, TranslatePipe],
  templateUrl: './acceptance-scripts.component.html',
  styles: `
    .script-steps { margin: 0; padding-inline-start: 1.25rem; }
    .script-steps > li { padding-block: .75rem; }
    .script-steps > li + li { border-block-start: 1px solid var(--color-line); }
    .script-step { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem 1rem; }
    .script-note { margin-block-start: .5rem; }
  `,
})
export class AcceptanceScriptsComponent implements OnInit {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);
  private readonly router = inject(Router);

  /** The script that is open. */
  readonly id = input<string>();

  /** Null while they are fetched. */
  readonly scripts = signal<AcceptanceScript[] | null>(null);
  /** Why they could not be. */
  readonly listError = signal<string | null>(null);
  readonly columns = computed<DataColumn<AcceptanceScript>[]>(() => [
    { key: 'name', label: this.lang.translate('acceptanceScripts.name'), note: s => s.description ?? '' },
    { key: 'steps', label: this.lang.translate('acceptanceScripts.steps'), kind: 'number', value: s => s.steps.length },
    { key: 'last_passed', label: this.lang.translate('acceptanceScripts.lastResult'), kind: 'status', value: s => s.last_run_at ? (s.last_passed ? 'passed' : 'failed') : 'never' },
    { key: 'last_run_at', label: this.lang.translate('acceptanceScripts.lastRun'), kind: 'moment', wideOnly: true },
  ]);
  readonly active = computed(() => this.scripts()?.find(({ id }) => id === this.id()) ?? null);
  /** One mark for each step; none of them made when a script opens. */
  readonly marks = linkedSignal<StepState[]>(() => this.active()?.steps.map(() => ({ passed: null, note: '' })) ?? []);
  readonly result = linkedSignal<ChecklistRunResult | null>(() => { this.id(); return null; });
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  /** Every step is marked. */
  readonly complete = computed(() => this.marks().length > 0 && this.marks().every(m => m.passed !== null));

  ngOnInit(): void { this.load(); }

  load(): void {
    this.listError.set(null);
    this.sdk.getAllPages<AcceptanceScript>('/api/v1/acceptance-scripts').subscribe({
      next: scripts => this.scripts.set(scripts),
      error: (e: ApiError) => this.listError.set(this.lang.errorText(e)),
    });
  }

  /** Back to the list, with the result of the run in it. */
  close(): void {
    void this.router.navigate([], { queryParams: {} });
    this.load();
  }

  mark(index: number, passed: boolean): void {
    this.marks.update(ms => ms.map((m, i) => (i === index ? { ...m, passed } : m)));
  }

  note(index: number, note: string): void {
    this.marks.update(ms => ms.map((m, i) => (i === index ? { ...m, note } : m)));
  }

  record(script: AcceptanceScript): void {
    this.busy.set(true);
    this.error.set(null);
    const steps = this.marks().map(m => ({ passed: m.passed === true, note: m.note.trim() || null }));
    this.sdk.post<ChecklistRunResult>(`/api/v1/acceptance-scripts/${script.id}/runs`, { body: { steps } }).subscribe({
      next: r => { this.busy.set(false); this.result.set(r); },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }
}
