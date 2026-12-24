import { JsonPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, ScreenService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import {
  CopyComponent, MenuComponent, MessageComponent, OutcomeComponent, PageHeaderComponent, type PickChoice, PickListComponent, StatusComponent, pageWork,
} from '@attome/base/ui';
import { GraphCanvasComponent, type GraphDoc } from '@attome/xrm/canvas';
import { AccessService } from '@attome/xrm/core/access/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNameComponent } from '@attome/xrm/core/shipped-names';

import { FlowWords } from '../flow-words';
import { type FlowRunDetail, WorkflowAdminService } from '../services/workflow-admin.service';
import { placedGraph } from '../workflow-designer/workflow-designer.component';
import { inOrder, marksOf, pathOf, spanOf, untilThen } from './run-record';

/** How often a run that still goes on is read again. */
const WATCH_MS = 5000;
const GOING = new Set(['queued', 'running', 'waiting']);
/** Whose name stands on a run that a change of a record started. */
const FLOWS_THEMSELVES = '00000000-0000-0000-0000-00570f100001';
const CHANGES = ['create', 'update', 'delete', 'restore', 'merge'];
const EMPTY: GraphDoc = { nodes: [], edges: [] };

/**
 * One run of a flow (M2-T3): where it stands, what every step was given and
 * gave back, and the drawing with the way it took, which can be followed step
 * by step. A run that still goes on keeps itself up to date.
 */
@Component({
  selector: 'xrm-flow-run',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CopyComponent, GraphCanvasComponent, JsonPipe, MenuComponent, MessageComponent, OutcomeComponent, PageHeaderComponent, PickListComponent, RecordNameComponent, RouterLink,
    StatusComponent, TranslatePipe,
  ],
  templateUrl: './flow-run.component.html',
  styles: 'pre { margin: 0; max-block-size: 22rem; overflow: auto; }',
})
export class FlowRunComponent {
  private readonly service = inject(WorkflowAdminService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly dialog = inject(DialogService);
  private readonly access = inject(AccessService);
  protected readonly words = inject(FlowWords);
  protected readonly screen = inject(ScreenService);

  readonly id = input.required<string>();

  protected readonly person = PERSON;
  protected readonly work = pageWork(() => this.read());
  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ id: this.id(), turn: this.turn() }), ({ id }) => this.service.run(id));
  protected readonly run = this.found.value;
  protected readonly going = computed(() => GOING.has(this.run()?.status ?? ''));

  /** The flow as it was when it ran. The drawing is only asked for once, however often the run is read again. */
  private readonly drawnFrom = computed(() => {
    const run = this.run();
    return run && `${run.definition_id}/${run.definition_version_id}`;
  });
  private readonly version = answerTo(() => this.drawnFrom(), from => {
    const [flow, version] = from.split('/');
    return this.service.getVersion(flow, version);
  });
  protected readonly graph = computed(() => {
    const version = this.version.value();
    return version ? placedGraph(version.graph) : EMPTY;
  });
  protected readonly kinds = computed(() => this.words.drawn());
  protected readonly ways = computed(() => this.words.ways(this.graph()));

  /** The place in the run that is being looked at; `null` is now. */
  protected readonly place = signal<number | null>(null);
  protected readonly ordered = computed(() => inOrder(this.run()?.node_runs ?? []));
  protected readonly shown = computed(() => untilThen(this.run()?.node_runs ?? [], this.place()));
  protected readonly marks = computed(() => marksOf(this.shown(), state => this.words.step(state)));
  protected readonly path = computed(() => pathOf(this.shown(), this.graph()));
  protected readonly where = computed(() => {
    const [place, total] = [this.place(), this.format.number(this.ordered().length)];
    return place === null ? '' : this.say('place', { n: this.format.number(place + 1), total });
  });

  /** The step that is open: the one that failed, else the last one that ran. */
  protected readonly step = linkedSignal<string | null, string | null>({
    source: () => (this.ordered().find(one => one.status === 'failed') ?? this.ordered().filter(one => one.started_at).at(-1))?.node_id ?? null,
    computation: (first, earlier) => earlier?.value ?? first,
  });
  protected readonly steps = computed<PickChoice[]>(() => [...new Set(this.shown().map(one => one.node_id))].map(id => {
    const latest = this.shown().filter(one => one.node_id === id);
    const state = this.words.step(latest.at(-1)?.status ?? '');
    return {
      id, name: this.nameOf(id), count: latest.length > 1 ? this.format.number(latest.length) : undefined,
      ...(latest.at(-1)?.status === 'failed' ? { problem: state } : { note: state }),
    };
  }));
  protected readonly rounds = computed(() => this.shown().filter(one => one.node_id === this.step()));

  /** Why it stopped. */
  protected readonly fault = computed(() => {
    const failed = this.run()?.status === 'failed' ? this.ordered().filter(one => one.status === 'failed').at(-1) : undefined;
    return failed ? { step: this.nameOf(failed.node_id), why: failed.last_error } : null;
  });
  protected readonly startedBy = computed(() => {
    const run = this.run();
    const how = (run?.context ?? {}) as Record<string, unknown>;
    if (how['trigger'] === 'schedule') return this.say('by.schedule');
    if (run?.started_by && run.started_by !== FLOWS_THEMSELVES) return null;
    const change = CHANGES.find(one => one === how['operation']);
    return change ? this.say(`by.${change}`) : '—';
  });
  protected readonly took = computed(() => {
    const span = this.run() && spanOf(this.run() as FlowRunDetail);
    return span === null ? null : this.words.took(span);
  });
  /** A run on a record can be kept as a test; tests belong to whoever looks after the deployment. */
  protected readonly testable = computed(() => this.run()?.status === 'failed' && !!this.run()?.record_id && this.access.hasPrivilege('admin.deployment'));
  protected readonly made = signal<string | null>(null);

  constructor() {
    this.access.ready().subscribe();
    effect(onCleanup => {
      if (!this.going() || this.found.loading()) return;
      const timer = setTimeout(() => this.read(), WATCH_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected read(): void { this.turn.update(turn => turn + 1); }

  protected nameOf(id: string): string {
    const node = this.graph().nodes.find(one => one.id === id);
    return node ? this.words.name(node) : this.say('step');
  }
  protected moment(at: string): string { return this.format.moment(at); }
  protected spanOf(run: { started_at: string | null; completed_at: string | null }): string | null {
    const span = spanOf(run);
    return span === null ? null : this.words.took(span);
  }

  /** Follows the run from step to step; past the last one stands the run as it is now. */
  protected go(by: -1 | 1): void {
    const last = this.ordered().length - 1;
    const next = (this.place() ?? last) + by;
    this.place.set(next >= last ? null : Math.max(0, next));
    this.step.set(this.ordered()[Math.min(Math.max(0, next), last)]?.node_id ?? null);
  }

  protected act(what: 'retry' | 'pause' | 'resume'): void {
    const run = this.run();
    if (run) void this.work.run(this.service.control(run.id, what, run.row_version), this.say(`said.${what}`), this.say('moved'));
  }

  protected async stop(): Promise<void> {
    const run = this.run();
    if (!run || !await this.dialog.confirm({ title: this.say('stopTitle'), message: this.say('stopText'), confirmText: this.say('stop'), variant: 'danger' })) return;
    void this.work.run(this.service.control(run.id, 'cancel', run.row_version), this.say('said.cancel'), this.say('moved'));
  }

  protected async keepAsTest(): Promise<void> {
    const kept = await this.work.run(this.service.testFromRun(this.id()));
    if (kept) this.made.set(kept.answer.name);
  }

  private say(key: string, params?: Record<string, string>): string { return this.lang.translate(`flowRuns.${key}`, params); }
}
