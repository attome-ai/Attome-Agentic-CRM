import { ChangeDetectionStrategy, Component, type WritableSignal, computed, inject, input, linkedSignal, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { type ApiError, LangService, LocalFormat, ScreenService, TranslatePipe, UnsavedWork, compareText } from '@attome/base';
import { MenuComponent, MessageComponent } from '@attome/base/ui';
import {
  type DesignCheck, DesignChecksComponent, DesignerComponent, type GraphDoc, type GraphDocNode, type GraphNodeMark, GraphCanvasComponent, type Tool, ToolListComponent, designError, inputFor,
  outputsOf, refusalText,
} from '@attome/xrm/canvas';
import { humanise } from '@attome/xrm/core/admin/data';
import { entityFormRoute } from '@attome/xrm/core/entity/data';
import { answerTo } from '@attome/xrm/core/query/data';
import type { JourneyPublishResult, PersonRun } from '@attome/xrm/marketing/journey';
// On a line of its own: these are only loaded for a journey.
import { JourneyCountsOverlayComponent, PersonPathComponent, VersionMoveDialogComponent } from '@attome/xrm/marketing/journey';
import { type Observable, firstValueFrom, forkJoin, map, of, switchMap } from 'rxjs';

import { placedGraph } from '../flow-graph';
import { STEP_GROUPS, STEP_ICONS } from '../flow-steps';
import { FlowWords } from '../flow-words';
import { marksOf, pathOf } from '../runs/run-record';
import { type FlowCoverage, type SimulateResponse, type VersionDetail, WorkflowAdminService } from '../services/workflow-admin.service';
import { FlowLists } from './flow-lists';
import { FlowProblems } from './flow-problems';
import { FlowSettingsComponent } from './flow-settings.component';
import { FlowTestsComponent } from './flow-tests.component';
import { FlowTryComponent } from './flow-try.component';
import { coverageMarks, simulatedPath, simulationMarks } from './simulation';
import { StepListComponent } from './step-list.component';
import { VersionDiffComponent } from './version-diff.component';

type Panel = 'try' | 'tests' | 'person';
type Marks = Record<string, GraphNodeMark[]>;
const KINDS: ReadonlySet<string> = new Set(['flow', 'journey', 'nurture', 'sequence']);

/** One version of a flow under design: its steps as a drawing or a list, what each of them is set to, and what it would do. */
@Component({
  selector: 'attome-workflow-designer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DesignChecksComponent, DesignerComponent, FlowSettingsComponent, FlowTestsComponent, FlowTryComponent, GraphCanvasComponent, JourneyCountsOverlayComponent, MenuComponent, MessageComponent,
    PersonPathComponent, StepListComponent, ToolListComponent, TranslatePipe, VersionDiffComponent, VersionMoveDialogComponent,
  ],
  providers: [FlowLists, FlowProblems],
  templateUrl: './workflow-designer.component.html',
  styles: `
    :host { display: block; block-size: 100%; min-block-size: 0; }
    h2, .notice p { margin: 0; }
    .notice > div { display: grid; justify-items: start; gap: .5rem; }
    [hidden] { display: none; }
  `,
})
export class WorkflowDesignerComponent {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly router = inject(Router);
  private readonly service = inject(WorkflowAdminService);
  private readonly problems = inject(FlowProblems);
  protected readonly words = inject(FlowWords);
  protected readonly lists = inject(FlowLists);

  readonly definitionId = input.required<string>();
  readonly versionId = input.required<string>();

  protected readonly canvas = viewChild(GraphCanvasComponent);

  // ── The flow and its version ─────────────────────────────────

  protected readonly turn = signal(0);
  protected readonly found = answerTo(
    () => ({ flow: this.definitionId(), version: this.versionId(), turn: this.turn() }),
    asked => forkJoin({ flow: this.service.getDefinition(asked.flow), version: this.service.getVersion(asked.flow, asked.version) }).pipe(
      switchMap(({ flow, version }) => (flow.kind === 'journey' ? this.service.journeyOf(flow.logicalname) : of(null)).pipe(map(journey => ({ flow, version, journey })))),
    ),
  );
  private readonly here = computed(() => { const found = this.found.value(); return found?.version.id === this.versionId() ? found : null; });
  protected readonly flow = computed(() => this.here()?.flow ?? null);
  /** The record of the journey that this flow is the way of. */
  protected readonly journey = computed(() => this.here()?.journey ?? null);
  protected readonly version = linkedSignal<VersionDetail | null>(() => this.here()?.version ?? null);
  /** The flow as it was read; what is done to it since is in the drawing. */
  protected readonly drawn = computed(() => { const here = this.here(); return here && placedGraph(here.version.graph); });
  protected readonly current = linkedSignal<GraphDoc>(() => this.drawn() ?? { nodes: [], edges: [] });
  private readonly saved = linkedSignal<GraphDoc>(() => this.drawn() ?? { nodes: [], edges: [] });
  protected readonly dirty = computed(() => this.current() !== this.saved() && JSON.stringify(this.current()) !== JSON.stringify(this.saved()));
  protected readonly readonly = computed(() => this.version()?.status !== 'draft');
  /** Another version that is still being changed. */
  protected readonly draft = computed(() => this.flow()?.versions.find(one => one.status === 'draft' && one.id !== this.versionId()) ?? null);
  protected readonly kind = computed(() => { const kind = this.flow()?.kind ?? 'flow'; return KINDS.has(kind) ? kind : 'flow'; });
  protected readonly back = computed(() => `${entityFormRoute('workflow_definition').join('/')}?id=${encodeURIComponent(this.definitionId())}`);

  protected readonly kinds = computed(() => this.words.kinds(true));
  protected readonly names = computed(() => this.words.names(this.current()));
  // Where a step has several ways out, these stand on its card.
  protected readonly ways = computed(() => this.words.ways(this.current(), port => port === 'on_error'));

  constructor() {
    inject(UnsavedWork).watch(() => this.dirty());
    this.lists.apps.need();
  }

  /** What is open or said about one version; another one that opens here starts afresh. */
  private ofVersion<T>(empty: T): WritableSignal<T> {
    return linkedSignal<string, T>({ source: () => this.versionId(), computation: () => empty });
  }

  // ── What there is to add ─────────────────────────────────────

  /** What comes out of the way that is pressed, for steps that could follow it. */
  private readonly pressed = computed(() => {
    const from = this.canvas()?.pending()?.from;
    if (!from) return null;
    const type = this.current().nodes.find(node => node.id === from.node)?.type;
    return outputsOf(this.kinds().find(kind => kind.type === type)).find(port => port.name === from.port)?.portType ?? 'any';
  });

  protected readonly tools = computed(() => {
    const pressed = this.pressed();
    const fits = (type: string) => { const kind = this.kinds().find(one => one.type === type); return !!kind && (pressed === null || !!inputFor(kind, pressed)); };
    const tool = (type: string, config: Record<string, unknown> = {}, note = ''): Tool => ({
      key: String(config['handler'] ?? type), label: this.words.does({ type, config }), icon: STEP_ICONS[type], note, make: () => ({ type, config }),
    });
    const apps = !fits('module_step') ? [] : (this.lists.apps.all() ?? []).filter(app => app.available && app.licensed)
      .map(app => tool('module_step', { handler: app.key }, this.words.app(app.key))).sort((a, b) => compareText(a.label, b.label, this.lang.intlLocale()));
    return [
      ...STEP_GROUPS.map(({ key, types }) => ({ key, tools: types.filter(fits).map(type => tool(type)) })),
      { key: 'apps', tools: apps },
    ].filter(group => group.tools.length);
  });
  protected readonly refused = computed(() => { const refusal = this.canvas()?.refusal(); return refusal ? refusalText(this.lang, refusal) : ''; });

  // ── What is wrong, and what a try showed ─────────────────────

  /** What keeps it from being published or run; a published version has been through that. */
  private readonly wrongs = computed(() => (this.readonly() ? [] : this.problems.of(this.current(), this.kinds())));
  protected readonly nothingChosen = computed(() => { const canvas = this.canvas(); return !!canvas && !canvas.selectedNodes().length && canvas.selectedEdge() === null && !canvas.group(); });
  protected readonly wrong = computed(() => { const chosen = this.canvas()?.selectedNodes() ?? []; return chosen.length === 1 ? this.wrongs().filter(one => one.step === chosen[0]).map(one => one.words) : []; });
  protected readonly checks = computed((): DesignCheck[] => this.wrongs().map(({ step, level, words }, index) => ({
    key: `${step ?? ''}${index}`, level, words: step ? this.words.pair(this.names().get(step) ?? step, words) : words, show: step ? () => this.show(step) : undefined,
  })));

  protected readonly result = this.ofVersion<SimulateResponse | null>(null);
  protected readonly coverage = this.ofVersion<FlowCoverage | null>(null);
  protected readonly person = this.ofVersion<PersonRun | null>(null);
  protected readonly marks = computed((): Marks => {
    const [result, coverage, person] = [this.result(), this.coverage(), this.person()];
    if (result) return simulationMarks(result, state => this.words.step(state));
    if (coverage) return coverageMarks(coverage, this.lang.translate('flowDesigner.tests.notReached'));
    if (person) return marksOf(person.steps, state => this.words.step(state));
    const marks: Marks = {};
    // One mark for each step, with everything that is wrong there.
    for (const { step, words } of this.wrongs()) if (step) marks[step] = [{ tone: 'problem', note: [marks[step]?.[0].note, words].filter(Boolean).join(' ') }];
    return marks;
  });
  protected readonly lit = computed(() => (this.result() ? simulatedPath(this.result(), this.current()) : this.person() ? pathOf(this.person()?.steps ?? [], this.current()) : []));

  protected onChanged(doc: GraphDoc): void {
    this.current.set(doc);
    this.notice.set(null);
    // What a try showed is no longer about this flow.
    this.result.set(null);
    this.coverage.set(null);
  }

  // ── What is shown ────────────────────────────────────────────

  protected readonly view = signal<'drawing' | 'steps'>(inject(ScreenService).phone() ? 'steps' : 'drawing');
  protected readonly panel = this.ofVersion<Panel | null>(null);
  protected readonly comparing = this.ofVersion(false);

  protected open(panel: Panel): void { this.close(); this.panel.set(panel); }
  protected toggle(panel: Panel): void { if (this.panel() === panel) this.close(); else this.open(panel); }
  protected close(): void {
    this.panel.set(null);
    this.result.set(null);
    this.coverage.set(null);
    this.person.set(null);
  }
  protected show(step: string): void {
    if (this.view() === 'drawing') this.canvas()?.reveal(step);
    else this.canvas()?.selectNode(step);
  }

  // ── Saving and publishing ────────────────────────────────────

  protected readonly busy = signal(false);
  protected readonly error = this.ofVersion<string | null>(null);
  protected readonly notice = this.ofVersion<string | null>(null);
  /** The journey's people are asked about before another version of it counts. */
  protected readonly moving = this.ofVersion(false);

  private async work<T>(what: Observable<T>): Promise<T | null> {
    if (this.busy()) return null;
    this.busy.set(true);
    this.error.set(null);
    this.notice.set(null);
    try {
      return await firstValueFrom(what);
    } catch (error) {
      this.error.set(designError(this.lang, error as ApiError));
      return null;
    } finally { this.busy.set(false); }
  }

  protected async save(): Promise<boolean> {
    const [version, graph] = [this.version(), this.current()];
    if (!version || this.readonly()) return false;
    const done = await this.work(this.service.updateVersionGraph(this.definitionId(), version.id, { graph, row_version: version.row_version }));
    if (!done) return false;
    this.version.set(done);
    this.saved.set(graph);
    return true;
  }

  /** What is drawn is what gets tried: it is saved first. */
  protected readonly ready = async (): Promise<boolean> => (this.dirty() ? this.save() : true);

  protected async publish(): Promise<void> {
    const errors = this.wrongs().filter(one => one.level === 'error').length;
    if (errors) {
      this.canvas()?.clear();
      this.error.set(this.lang.translate('flowDesigner.notYet', { count: errors, n: this.format.number(errors) }));
      return;
    }
    if (!(await this.ready())) return;
    if (this.journey()) { this.moving.set(true); return; }
    const done = await this.work(this.service.publishVersion(this.definitionId(), this.versionId()));
    if (done) this.isPublished(done, this.lang.translate('flowDesigner.published'));
  }

  protected moved({ moved, kept }: JourneyPublishResult): void {
    this.moving.set(false);
    const version = this.version();
    if (version) this.isPublished({ ...version, status: 'published' }, this.lang.translate('flowDesigner.publishedJourney', { moved: this.format.number(moved), kept: this.format.number(kept) }));
  }

  private isPublished(version: VersionDetail, said: string): void {
    this.version.set(version);
    this.notice.set(said);
    // The flow's other versions are what they were no longer.
    this.turn.update(turn => turn + 1);
  }

  /** A published version stays as it is: changes are made in a new one that starts from it. */
  protected async draftIt(): Promise<void> {
    const draft = this.draft() ?? await this.work(this.service.createVersion(this.definitionId(), { graph: this.current() }));
    if (draft) this.goTo(this.definitionId(), draft.id);
  }

  /** Opens the flow that a step starts: its draft, else its newest version. */
  protected async openSubflow({ config }: GraphDocNode): Promise<void> {
    const name = String(config?.['definition_logicalname'] ?? '');
    if (!name) { this.error.set(this.lang.translate('flowDesigner.noSubflow')); return; }
    const flow = await this.work(this.service.listDefinitions().pipe(switchMap(all => {
      const one = all.find(flow => flow.logicalname === name);
      return one ? this.service.getDefinition(one.id) : of(undefined);
    })));
    if (flow === null) return;
    const versions = [...flow?.versions ?? []].sort((a, b) => b.version_number - a.version_number);
    const target = versions.find(one => one.status === 'draft') ?? versions[0];
    if (flow && target) this.goTo(flow.id, target.id);
    else this.error.set(this.lang.translate('flowDesigner.subflowMissing', { name: humanise(name) }));
  }

  private goTo(flow: string, version: string): void { void this.router.navigate(['/xrm/admin/workflow/definitions', flow, 'versions', version]); }
}
