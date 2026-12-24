import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, PageHeaderComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';

import { FlowWords } from '../flow-words';
import { type FlowRun, WorkflowAdminService } from '../services/workflow-admin.service';
import { spanOf } from './run-record';

const STATES = ['failed', 'running', 'waiting', 'paused', 'queued', 'completed', 'cancelled'] as const;
const EACH = 50;

/** Every time a flow ran: which one, on which record, how it ended and, when it failed, why. */
@Component({
  selector: 'xrm-flow-runs',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, PageHeaderComponent, RecordNameComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'flowRuns.title' | translate" [lead]="'flowRuns.lead' | translate" />
      <base-data-table testId="flow-runs" [columns]="columns()" [rows]="found.value()?.items" [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="each" (turned)="page.set($event)"
                       [error]="found.error()" (retry)="turn.set(turn() + 1)" [label]="'flowRuns.title' | translate"
                       [emptyHeading]="(narrowed() ? 'flowRuns.nothingFits' : 'flowRuns.none') | translate" [emptyText]="narrowed() ? '' : ('flowRuns.noneText' | translate)">
        <select tableFilter data-flow [attr.aria-label]="'flowRuns.flow' | translate" (change)="narrow({ flow: $any($event.target).value || null })">
          <option value="">{{ 'flowRuns.allFlows' | translate }}</option>
          @for (one of flows.value() ?? []; track one.id) { <option [value]="one.id" [selected]="one.id === flow()">{{ one.name }}</option> }
        </select>
        <select tableFilter data-state [attr.aria-label]="'flowRuns.state' | translate" (change)="narrow({ state: $any($event.target).value || null })">
          <option value="">{{ 'flowRuns.allStates' | translate }}</option>
          @for (one of states; track one) { <option [value]="one" [selected]="one === shown()">{{ words.run(one) }}</option> }
        </select>
        <ng-template [baseCell]="found.value()?.items" column="record" let-row>
          @if (row.entity && row.record_id) { <xrm-record-name [entity]="row.entity" [id]="row.record_id" link /> } @else { — }
        </ng-template>
      </base-data-table>
    </section>
  `,
})
export class FlowRunsComponent {
  private readonly service = inject(WorkflowAdminService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly words = inject(FlowWords);

  readonly flow = input<string>();
  readonly state = input<string>();

  protected readonly states = STATES;
  protected readonly each = EACH;
  protected readonly turn = signal(0);
  protected readonly shown = computed(() => STATES.find(one => one === this.state()) ?? null);
  protected readonly narrowed = computed(() => !!this.flow() || !!this.shown());
  protected readonly page = linkedSignal<string, number>({ source: () => `${this.flow() ?? ''} ${this.shown() ?? ''}`, computation: () => 1 });
  protected readonly flows = answerTo(() => true, () => this.service.listDefinitions());
  protected readonly found = answerTo(
    () => ({ flow: this.flow() || null, state: this.shown(), page: this.page(), turn: this.turn() }),
    ({ flow, state, page }) => this.service.runs({ flow, state, page, pageSize: EACH }),
  );

  protected readonly columns = computed<DataColumn<FlowRun>[]>(() => [
    { key: 'flow', label: this.say('flow'), link: run => `/xrm/admin/workflow/instances/${run.id}`, note: run => run.error, sortable: false },
    { key: 'record', label: this.say('record'), sortable: false },
    { key: 'status', label: this.say('state'), kind: 'status', value: run => this.words.run(run.status), tone: run => this.words.runTone(run.status), sortable: false },
    { key: 'started_at', label: this.say('started'), kind: 'moment', sortable: false },
    { key: 'took', label: this.say('took'), value: run => spanOf(run), written: run => this.words.took(spanOf(run) ?? 0), sortable: false },
  ]);

  protected narrow(queryParams: Record<string, string | null>): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge' });
  }

  private say(key: string): string { return this.lang.translate(`flowRuns.${key}`); }
}
