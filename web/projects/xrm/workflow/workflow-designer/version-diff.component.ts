import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, output, signal, untracked } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, ModalComponent, type Tone, stateText } from '@attome/base/ui';
import { type GraphDoc, type GraphDocEdge, type GraphDocNode, edgeKey } from '@attome/xrm/canvas';
import { answerTo } from '@attome/xrm/core/query/data';

import { placedGraph } from '../flow-graph';
import { FlowWords } from '../flow-words';
import { type VersionSummary, WorkflowAdminService } from '../services/workflow-admin.service';
import { FlowLists, isListed } from './flow-lists';
import { SettingWords } from './setting-words';

/** One setting that differs between two versions of a node. */
export interface SettingChange { key: string; before: unknown; after: unknown }
export interface NodeChange { id: string; type: string; typeBefore: string | null; settings: SettingChange[] }

export interface GraphDiff {
  added: GraphDocNode[];
  removed: GraphDocNode[];
  changed: NodeChange[];
  edgesAdded: GraphDocEdge[];
  edgesRemoved: GraphDocEdge[];
}

/** A value's text with its object keys sorted, so key order is no difference. Pure. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      return Object.fromEntries(Object.keys(o).sort().map(k => [k, o[k]]));
    }
    return v;
  }) ?? '';
}

/**
 * M2-T4 — what changed from `before` to `after`: nodes added and removed,
 * nodes whose type or settings changed, and connections. Moving a node on the
 * canvas, groups and notes change nothing a flow does, so they are no
 * difference. Pure.
 */
export function diffGraphs(before: GraphDoc, after: GraphDoc): GraphDiff {
  const old = new Map(before.nodes.map(n => [n.id, n]));
  const now = new Map(after.nodes.map(n => [n.id, n]));
  const changed: NodeChange[] = [];
  for (const node of after.nodes) {
    const prev = old.get(node.id);
    if (!prev) continue;
    const keys = [...new Set([...Object.keys(prev.config ?? {}), ...Object.keys(node.config ?? {})])].sort();
    const settings = keys.flatMap(key => {
      const was = prev.config?.[key];
      const is = node.config?.[key];
      return canonical(was) === canonical(is) ? [] : [{ key, before: was, after: is }];
    });
    if (settings.length || prev.type !== node.type) {
      changed.push({ id: node.id, type: node.type, typeBefore: prev.type === node.type ? null : prev.type, settings });
    }
  }
  const oldEdges = new Set(before.edges.map(edgeKey));
  const newEdges = new Set(after.edges.map(edgeKey));
  return {
    added: after.nodes.filter(n => !old.has(n.id)),
    removed: before.nodes.filter(n => !now.has(n.id)),
    changed,
    edgesAdded: after.edges.filter(e => !oldEdges.has(edgeKey(e))),
    edgesRemoved: before.edges.filter(e => !newEdges.has(edgeKey(e))),
  };
}

/** The version to compare with first: the one before this, else any other. Pure. */
export function defaultBase(versions: readonly VersionSummary[], current: string): VersionSummary | null {
  const here = versions.find(v => v.id === current);
  const others = versions.filter(v => v.id !== current).sort((a, b) => b.version_number - a.version_number);
  if (!here) return others[0] ?? null;
  return others.find(v => v.version_number < here.version_number) ?? others[0] ?? null;
}

/** One thing that differs: what happened to it, its name, and what about it. */
interface Difference { readonly what: 'added' | 'removed' | 'changed' | 'lineAdded' | 'lineRemoved'; readonly name: string; readonly lines: readonly string[] }
const TONES: Readonly<Record<Difference['what'], Tone>> = { added: 'good', removed: 'danger', changed: 'info', lineAdded: 'good', lineRemoved: 'danger' };

/** What this flow does differently from another version of it, as it stands in the designer, in words. */
@Component({
  selector: 'xrm-version-diff',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ModalComponent, TranslatePipe],
  providers: [SettingWords],
  template: `
    <base-modal [open]="true" wide testId="flow-compare" [heading]="'flowDesigner.diff.title' | translate" (closed)="closed.emit()">
      @if (others().length) {
        <div class="field-stack">
          <label class="field"><span>{{ 'flowDesigner.diff.against' | translate }}</span>
            <select data-testid="compare-with" (change)="chosen.set($any($event.target).value)">
              @for (one of others(); track one.id) { <option [value]="one.id" [selected]="one.id === chosen()">{{ called(one) }}</option> }
            </select></label>
          @if (base.error(); as error) {
            <base-message kind="error" [text]="error" (retry)="turn.set(turn() + 1)" />
          } @else if (differences(); as all) {
            <div class="card"><ul class="row-list" data-testid="compare-rows">
              @for (one of all; track $index) {
                <li [attr.data-what]="one.what"><span class="row-text"><span dir="auto">{{ one.name }}</span>@for (line of one.lines; track $index) { <span class="row-note" dir="auto">{{ line }}</span> }</span>
                  <span class="badge" [attr.data-tone]="tones[one.what]">{{ 'flowDesigner.diff.' + one.what | translate }}</span></li>
              } @empty { <li class="muted">{{ 'flowDesigner.diff.same' | translate }}</li> }
            </ul></div>
          } @else { <base-message kind="loading" /> }
        </div>
      } @else { <p class="muted" data-testid="compare-only">{{ 'flowDesigner.diff.onlyVersion' | translate }}</p> }
      <ng-container modalActions><button type="button" class="btn" (click)="closed.emit()">{{ 'ui.close' | translate }}</button></ng-container>
    </base-modal>
  `,
})
export class VersionDiffComponent {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly service = inject(WorkflowAdminService);
  private readonly words = inject(FlowWords);
  private readonly settings = inject(SettingWords);
  private readonly lists = inject(FlowLists);

  readonly definitionId = input.required<string>();
  readonly versionId = input.required<string>();
  /** Every version of the flow. */
  readonly versions = input.required<readonly VersionSummary[]>();
  /** The flow as it stands in the designer, saved or not. */
  readonly doc = input.required<GraphDoc>();
  readonly closed = output<void>();

  protected readonly tones = TONES;
  protected readonly turn = signal(0);
  protected readonly others = computed(() => this.versions().filter(one => one.id !== this.versionId()).sort((a, b) => b.version_number - a.version_number));
  protected readonly chosen = linkedSignal(() => defaultBase(this.versions(), this.versionId())?.id ?? null);
  protected readonly base = answerTo(
    () => { const [id, turn] = [this.chosen(), this.turn()]; return id ? { id, turn } : null; },
    ({ id }) => this.service.getVersion(this.definitionId(), id),
  );

  private readonly before = computed(() => { const version = this.base.value(); return version?.id === this.chosen() ? placedGraph(version?.graph) : null; });
  private readonly diff = computed(() => { const before = this.before(); return before && diffGraphs(before, this.doc()); });
  protected readonly differences = computed((): Difference[] | null => {
    const [before, diff] = [this.before(), this.diff()];
    if (!before || !diff) return null;
    const [was, is] = [this.words.names(before), this.words.names(this.doc())];
    // The lines of a step that is new or gone are no news.
    const between = ({ from_node: from, to_node: to }: GraphDocEdge) => was.has(from) && was.has(to) && is.has(from) && is.has(to);
    const line = (edge: GraphDocEdge) => this.lang.translate('flowDesigner.diff.line', { from: is.get(edge.from_node) ?? '', to: is.get(edge.to_node) ?? '' });
    const way = (edge: GraphDocEdge) => (this.words.isWay(edge.from_port) ? [this.words.way(edge.from_port)] : []);
    return [
      ...diff.added.map((node): Difference => ({ what: 'added', name: is.get(node.id) ?? node.id, lines: [] })),
      ...diff.removed.map((node): Difference => ({ what: 'removed', name: was.get(node.id) ?? node.id, lines: [] })),
      ...diff.changed.map(({ id, typeBefore, settings }): Difference => {
        const node = this.doc().nodes.find(one => one.id === id) as GraphDocNode;
        return {
          what: 'changed', name: is.get(id) ?? id,
          lines: [
            ...(typeBefore ? [this.lang.translate('flowDesigner.diff.typeWas', { type: this.words.does({ type: typeBefore }) })] : []),
            ...settings.flatMap(({ key, before: from, after }) => this.settings.changes(node, key, from, after)),
          ],
        };
      }),
      ...diff.edgesAdded.filter(between).map((edge): Difference => ({ what: 'lineAdded', name: line(edge), lines: way(edge) })),
      ...diff.edgesRemoved.filter(between).map((edge): Difference => ({ what: 'lineRemoved', name: line(edge), lines: way(edge) })),
    ];
  });

  constructor() {
    // Names of what was chosen from a list are read with that list.
    effect(() => {
      const needed = (this.diff()?.changed ?? []).flatMap(({ id, settings }) => {
        const step = this.doc().nodes.find(node => node.id === id);
        // What an app asks for lies together under `config`.
        return step ? this.settings.settingsOf(step).filter(({ key }) => settings.some(one => one.key === key || one.key === 'config')) : [];
      }).map(({ as }) => as).filter(isListed);
      untracked(() => { for (const what of new Set(needed)) this.lists.need(what); });
    });
  }

  /** "Version 3, published". */
  protected called(one: VersionSummary): string {
    return this.lang.translate('flowDesigner.diff.version', { n: this.format.number(one.version_number), state: stateText(this.lang, one.status) });
  }
}
