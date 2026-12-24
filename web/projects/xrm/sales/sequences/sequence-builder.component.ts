import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';
import { DataColumn, DataTableComponent, ModalComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { apiName } from '@attome/xrm/core/admin/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { switchMap } from 'rxjs';

/** What ends a contact's sequence. */
export type ExitOn = 'reply' | 'meeting' | 'stage_change';

export const EXITS: readonly ExitOn[] = ['reply', 'meeting', 'stage_change'];

/** A published sequence (`GET /api/v1/workflow/sequences`). */
export interface SequenceSummary {
  logicalname: string;
  name: string;
  published_version: number;
  exit_on: ExitOn[];
  active: number;
}

/** What an enrolment did. */
export interface EnrolOutcome {
  enrolled: number;
  skipped_active: number;
  skipped_missing: number;
}

/** A logical name from a display name; nobody sees it, so a name in another script gets a made-up one. */
export function logicalNameOf(name: string): string {
  return apiName(name) || `sequence_${crypto.randomUUID().slice(0, 8)}`;
}

/**
 * The first version of a new sequence: the trigger, then the sending window
 * in the contact's time zone. Steps are added in the workflow editor. Pure.
 */
export function starterGraph(exits: readonly ExitOn[]): Record<string, unknown> {
  return {
    nodes: [
      { id: 'start', type: 'trigger', config: { trigger_type: 'manual' } },
      {
        id: 'window',
        type: 'module_step',
        config: { handler: 'sequence.send_window', config: {} },
      },
    ],
    edges: [{ from_node: 'start', from_port: 'out', to_node: 'window', to_port: 'input' }],
    settings: { sequence: { exit_on: [...exits] } },
  };
}

/**
 * D17-T2: sales sequences. The published ones with how many contacts are in
 * each; a row enrols the contacts of a marketing list. "New sequence" asks
 * for a name and what ends it, then opens the flow editor, where its steps
 * are added and it is published.
 */
@Component({
  selector: 'xrm-sequence-builder',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, ModalComponent, PageHeaderComponent, RecordPickerComponent, RowActionsDirective, TranslatePipe],
  templateUrl: './sequence-builder.component.html',
})
export class SequenceBuilderComponent {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);
  private readonly router = inject(Router);

  readonly sequences = signal<SequenceSummary[] | null>(null);
  readonly selected = signal<string | null>(null);
  readonly listId = signal<string | null>(null);
  readonly busy = signal(false);
  readonly outcome = signal<EnrolOutcome | null>(null);
  /** Why an enrolment or a new sequence failed, shown in its own panel. */
  readonly error = signal<string | null>(null);
  readonly loadError = signal<string | null>(null);

  // The new-sequence form.
  readonly adding = signal(false);
  readonly newName = signal('');
  readonly newExits = signal<ExitOn[]>([...EXITS]);
  readonly creating = signal(false);
  readonly exits = EXITS;

  readonly current = computed(
    () => this.sequences()?.find(s => s.logicalname === this.selected()) ?? null,
  );
  readonly canEnrol = computed(() => !!this.current() && !!this.listId() && !this.busy());
  readonly canCreate = computed(() => !!this.newName().trim() && this.newExits().length > 0 && !this.creating());

  readonly columns = computed<DataColumn<SequenceSummary>[]>(() => [
    { key: 'name', label: this.lang.translate('sequences.name') },
    { key: 'active', label: this.lang.translate('sequences.active'), kind: 'number' },
    {
      key: 'exit_on', label: this.lang.translate('sequences.exitsLegend'), sortable: false, wideOnly: true,
      value: row => row.exit_on.map(e => this.lang.translate(`sequences.exit.${e}`)).join(' · '),
    },
  ]);

  constructor() {
    this.load();
  }

  load(): void {
    this.loadError.set(null);
    this.sdk.get<{ items: SequenceSummary[] }>('/api/v1/workflow/sequences', { query: { page_size: '200' } })
      .subscribe({
        next: r => this.sequences.set(r.items ?? []),
        error: (e: ApiError) => this.loadError.set(this.lang.errorText(e)),
      });
  }

  select(logicalname: string): void {
    this.selected.set(logicalname);
    this.listId.set(null);
    this.outcome.set(null);
    this.error.set(null);
  }

  enrol(): void {
    const sequence = this.current();
    const list = this.listId();
    if (!sequence || !list || this.busy()) return;
    this.busy.set(true);
    this.outcome.set(null);
    this.error.set(null);
    this.sdk.post<EnrolOutcome>(
      `/api/v1/workflow/sequences/${encodeURIComponent(sequence.logicalname)}/enrolments`,
      { body: { list_id: list } },
    )
      .subscribe({
        next: outcome => {
          this.busy.set(false);
          this.outcome.set(outcome);
          this.selected.set(null);
          this.load();
        },
        error: (e: ApiError) => {
          this.busy.set(false);
          this.error.set(this.lang.errorText(e));
        },
      });
  }

  toggleExit(exit: ExitOn): void {
    const now = this.newExits();
    this.newExits.set(now.includes(exit) ? now.filter(e => e !== exit) : [...now, exit]);
  }

  create(): void {
    if (!this.canCreate()) return;
    this.creating.set(true);
    this.error.set(null);
    this.sdk.post<{ id: string }>(
      '/api/v1/workflow/definitions',
      { body: {
        logicalname: logicalNameOf(this.newName()),
        name: this.newName().trim(),
        kind: 'sequence',
      } },
    )
      .pipe(
        switchMap(definition =>
          this.sdk.post<{ id: string; definition_id: string }>(
            `/api/v1/workflow/definitions/${definition.id}/versions`,
            { body: { graph: starterGraph(this.newExits()) } },
          ),
        ),
      )
      .subscribe({
        next: version => {
          this.creating.set(false);
          void this.router.navigate([
            '/xrm/admin/workflow/definitions', version.definition_id, 'versions', version.id,
          ]);
        },
        error: (e: ApiError) => {
          this.creating.set(false);
          this.error.set(e.kind === 'conflict' ? this.lang.translate('sequences.taken') : this.lang.errorText(e));
        },
      });
  }
}
