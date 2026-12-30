import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, model, output, signal, untracked } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { OutcomeComponent, StatusComponent, type Tone, pageWork } from '@attome/base/ui';
import type { GraphDoc, GraphDocNode } from '@attome/xrm/canvas';
import { humanise } from '@attome/xrm/core/admin/data';
import { FieldNames, FieldText, type FieldShape, fieldShape } from '@attome/xrm/core/entity/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { EntityNames, PERSON } from '@attome/xrm/core/shipped-names';

import { startsOn } from '../flow-data';
import { stepOrder } from '../flow-graph';
import { blocksOf } from '../flow-steps';
import { FlowWords } from '../flow-words';
import { type SimulateResponse, WorkflowAdminService } from '../services/workflow-admin.service';
import { FlowLists } from './flow-lists';
import { NamedValuesComponent } from './named-values.component';

type Row = Readonly<Record<string, unknown>>;
const objectOf = (value: unknown): Row => (value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {});

/** Steps that do nothing by themselves: only the way they took says something. */
const QUIET: ReadonlySet<string> = new Set(['trigger', 'condition', 'split', 'join', 'wait', 'approval', 'route']);
/** What stands in a result for the machine alone. */
const INNER = /^would_|^(?:auto_decided|input|fields|before|before_error|values|entity|blocked|exit)$/;
const SENDS: ReadonlySet<string> = new Set(['send_notification', 'webhook', 'connector']);
const TONES: Readonly<Record<string, Tone>> = { completed: 'good', would_wait: 'info', failed: 'danger' };

/** What a step would write or hand on, by its names: the fields of a record, or whatever its result holds; `before` is what stands there now. Pure. */
export function wouldBe(output: unknown): { entity: string; values: Row; before: Row } {
  const all = objectOf(output);
  const entity = typeof all['entity'] === 'string' ? all['entity'] : '';
  const written = objectOf(all['values']);
  const rest = Object.fromEntries(Object.entries(all).filter(([key, value]) => !INNER.test(key) && value !== null && value !== ''));
  return { entity, before: objectOf(all['before']), values: entity && Object.keys(written).length ? written : rest };
}

/**
 * Tries a flow on a real record without writing or sending anything: what
 * each step would do, which way it takes, and where it would stop. Whoever
 * tries it decides what is approved on the way.
 */
@Component({
  selector: 'xrm-flow-try',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NamedValuesComponent, OutcomeComponent, RecordPickerComponent, StatusComponent, TranslatePipe],
  host: { class: 'field-stack', 'data-testid': 'flow-try' },
  template: `
    <form class="field-stack" (submit)="$event.preventDefault(); run()">
      <p class="muted">{{ 'flowDesigner.try.lead' | translate }}</p>
      <div class="asked">
        @if (type(); as type) {
          <div class="field"><label for="try-record">{{ entities.label(type) }}</label>
            <xrm-record-picker inputId="try-record" testId="try-record" required [entity]="type" [(value)]="record" /></div>
        } @else {
          <div class="field"><label for="try-values">{{ 'flowDesigner.try.values' | translate }}</label>
            <xrm-named-values inputId="try-values" [values]="given()" (changed)="given.set($event ?? {})" /></div>
        }
        @for (step of decisions(); track step.id) {
          <label class="field"><span dir="auto">{{ step.name }}</span>
            <select [attr.data-decide]="step.id" (change)="decide(step.id, $any($event.target).value)">
              @for (way of step.ways; track way.value) { <option [value]="way.value" [selected]="way.value === (decided()[step.id] ?? step.ways[0].value)">{{ way.label }}</option> }
            </select></label>
        }
      </div>
      <div><button type="submit" class="btn-primary" data-testid="try-run" [disabled]="work.busy() || (!!type() && !record())"><i class="las la-play" aria-hidden="true"></i>{{ 'flowDesigner.try.run' | translate }}</button></div>
    </form>
    <base-outcome [work]="work" />
    @if (result(); as result) {
      <p class="notice" role="status" data-testid="try-result" [attr.data-tone]="tones[result.status] ?? 'neutral'"><span>{{ 'flowDesigner.try.is.' + result.status | translate }}</span></p>
      <ol class="row-list" data-testid="try-steps">
        @for (step of steps(); track $index) {
          <li [attr.data-step]="step.id" [attr.data-status]="step.status">
            <div class="row-text">
              <button type="button" class="btn-text" dir="auto" (click)="picked.emit(step.id)">{{ step.name }}</button>
              @if (step.way) { <span class="row-note" data-way>{{ step.way }}</span> }
              @if (step.held) { <span class="row-note" dir="auto" data-held>{{ step.held }}</span> }
              @if (step.error) { <span class="field-error" dir="auto">{{ step.error }}</span> }
              @if (step.facts.length) {
                <details class="more"><summary>{{ step.title }}</summary>
                  <dl class="facts">@for (fact of step.facts; track fact.name) { <dt dir="auto">{{ fact.name }}</dt><dd dir="auto">{{ fact.value || '—' }}</dd> }</dl></details>
              }
            </div>
            <base-status [state]="step.status" [label]="words.step(step.status)" [tone]="words.stepTone(step.status)" />
          </li>
        }
      </ol>
    }
  `,
  styles: `
    p { margin: 0; }
    .asked { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 16rem), 1fr)); gap: .75rem 1rem; }
    .more { display: grid; gap: .5rem; padding-block-start: .25rem; }
    .more > summary { font-size: var(--text-label); font-weight: 400; }
  `,
})
export class FlowTryComponent {
  protected readonly words = inject(FlowWords);
  protected readonly entities = inject(EntityNames);
  private readonly service = inject(WorkflowAdminService);
  private readonly lists = inject(FlowLists);
  private readonly fields = inject(FieldNames);
  private readonly texts = inject(FieldText);

  readonly definitionId = input.required<string>();
  readonly versionId = input.required<string>();
  readonly doc = input.required<GraphDoc>();
  /** Every step's name. */
  readonly names = input.required<ReadonlyMap<string, string>>();
  /** What is drawn gets saved first, as only a saved version can be tried; false when that did not work. */
  readonly ready = input.required<() => Promise<boolean>>();
  readonly result = model<SimulateResponse | null>(null);
  readonly picked = output<string>();

  protected readonly tones = TONES;
  protected readonly work = pageWork();

  // ── What it is tried with ────────────────────────────────────

  /** The list whose records a flow runs for at its times. */
  private readonly list = computed(() => { const id = this.doc().nodes.find(node => node.type === 'trigger')?.config?.['for_each_record_of']; return typeof id === 'string' ? id : ''; });
  protected readonly type = computed(() => startsOn(this.doc()) ?? this.lists.typeOfList(this.list()));
  protected readonly record = linkedSignal<string | null, string | null>({ source: this.type, computation: () => null });
  protected readonly given = signal<Record<string, unknown>>({});
  protected readonly decided = signal<Readonly<Record<string, string>>>({});
  /** The steps somebody decides, each with what can be decided. */
  protected readonly decisions = computed(() => stepOrder(this.doc()).flatMap(({ id, type, config }) => {
    const routes = Array.isArray(config?.['routes']) ? config['routes'].map(String) : [];
    const ways = type === 'approval' ? ['approved', 'rejected'].map(value => ({ value, label: this.words.way(value) })) : type === 'route' ? routes.map(value => ({ value, label: value })) : [];
    return ways.length ? [{ id, ways, name: this.names().get(id) ?? id }] : [];
  }));
  protected decide(step: string, way: string): void { this.decided.update(all => ({ ...all, [step]: way })); }

  constructor() { effect(() => { if (this.list()) untracked(() => this.lists.need('list')); }); }

  protected async run(): Promise<void> {
    this.result.set(null);
    this.work.clear();
    if (!(await this.ready()())) return;
    const [entity, id] = [this.type(), this.record()];
    const done = await this.work.run(this.service.simulateVersion(this.definitionId(), this.versionId(), {
      trigger_payload: entity ? {} : this.given(), approval_decisions: this.decided(), ...(entity && id ? { read_record: { entity, id } } : {}),
    }));
    if (done) this.result.set(done.answer);
  }

  // ── What came of it ──────────────────────────────────────────

  protected readonly steps = computed(() => (this.result()?.trace ?? []).filter(one => one.node_id).map(({ node_id: id, node_type: type, status, taken_port: way, output, error }) => {
    const step = this.doc().nodes.find(node => node.id === id) ?? { type };
    const { blocked, exit } = objectOf(output);
    const why = [blocked, exit].find((one): one is string => typeof one === 'string');
    const { entity, values, before } = wouldBe(output);
    return {
      id, status, error: error ?? '', name: this.names().get(id) ?? this.words.does({ type }), way: way && this.words.isWay(way) ? this.words.way(way) : '', held: why ? humanise(why) : '',
      title: this.words.would(entity && Object.keys(values).length ? 'writes' : SENDS.has(type) ? 'sends' : 'handsOn'),
      facts: status === 'skipped' || QUIET.has(type) ? [] : Object.entries(values).map(([name, value]) => this.fact(step, entity, name, value, values, before)),
    };
  }));

  /** One value by its name; one that changes with what stands there now. */
  private fact(step: Pick<GraphDocNode, 'type' | 'config'>, entity: string, name: string, value: unknown, row: Row, before: Row): { name: string; value: string } {
    const field = entity ? this.fields.field(entity, name) : undefined;
    const shape: FieldShape = field ? fieldShape(field) : name === 'recipient_user_ref' ? { name, type: 'lookup', target: PERSON } : { name, type: 'text' };
    const [is, was] = [this.texts.of(value, shape, row), name in before ? this.texts.of(before[name], shape, before) : ''];
    // What a step was set to goes by the name of that setting.
    const own = blocksOf(step, this.lists.apps.all()).find(({ all }) => all.some(({ key }) => key === name));
    return { name: entity ? this.fields.of(entity, name) : own ? this.words.setting(own.step, name) : this.words.holds(name), value: was && was !== is ? this.words.turned(was, is) : is };
  }
}
