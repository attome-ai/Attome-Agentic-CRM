import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal } from '@angular/core';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { type ComboOption, CopyComponent } from '@attome/base/ui';
import { type GraphCanvasComponent, type GraphDoc, type GraphNodeKind, type PortRef, connectCommand } from '@attome/xrm/canvas';
import { ruleFields } from '@attome/xrm/core/admin/conditions';
import { EntityService } from '@attome/xrm/core/entity/data';
import { answerTo } from '@attome/xrm/core/query/data';

import { seenBy, stepsBefore, writesInto } from '../flow-data';
import { settingCommands } from '../flow-graph';
import { type StepSetting, appOf, askedNow, blocksOf, withSetting } from '../flow-steps';
import { FlowWords } from '../flow-words';
import { FlowLists } from './flow-lists';
import { StepInputsComponent } from './step-inputs.component';
import { type SettingChange, type StepScene, StepSettingComponent } from './step-setting.component';

type Config = Readonly<Record<string, unknown>>;
/** Settings that lie together in a step, and where. */
interface Block { readonly path: string; readonly all: readonly StepSetting[]; readonly now: Config | null; readonly scene: StepScene }

/** What a condition decides by, one way or the other. */
const DECIDES: ReadonlySet<string> = new Set(['expression', 'field', 'op', 'value']);
const configOf = (value: unknown): Config | null => (value && typeof value === 'object' && !Array.isArray(value) ? value as Config : null);

/** The settings of whatever is chosen in a flow's drawing: a step with what comes into it, a line, or a group. */
@Component({
  selector: 'xrm-flow-settings',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CopyComponent, StepInputsComponent, StepSettingComponent, TranslatePipe],
  host: { class: 'field-stack' },
  template: `
    <!-- Another step is another form, also when it is of the same kind. -->
    @for (chosen of step() ? [step()!] : []; track chosen.node.id) {
      <header data-testid="flow-step">
        <h2 dir="auto">{{ words.does(chosen.node) }}</h2>
        @if (words.explains(chosen.node); as line) { <p class="muted">{{ line }}</p> }
      </header>
      @if (problems().length) {
        <div class="notice" data-tone="warning" data-testid="flow-step-problems"><i class="las la-exclamation-triangle" aria-hidden="true"></i>
          <div>@for (problem of problems(); track $index) { <p>{{ problem }}</p> }</div></div>
      }
      <fieldset class="bare field-stack" [disabled]="readonly()">
        @if (chosen.node.type === 'condition') {
          <div class="seg" role="group" [attr.aria-label]="'flowDesigner.how' | translate">
            <button type="button" data-how="compare" [attr.aria-pressed]="!byRule()" (click)="decide(false)">{{ 'flowDesigner.compare' | translate }}</button>
            <button type="button" data-how="rule" [attr.aria-pressed]="byRule()" (click)="decide(true)">{{ 'flowDesigner.rule' | translate }}</button>
          </div>
        }
        @for (block of blocks(); track block.path) {
          @for (setting of askedIn(block); track setting.key) {
            <xrm-step-setting [setting]="setting" [scene]="block.scene" [inputId]="'step-' + setting.key" [readonly]="readonly()" (changed)="change(block, $event)" (settled)="canvas().stack().endTyping()" />
          }
        }
        @if (takes()) {
          <h3>{{ 'flowDesigner.comesIn' | translate }}</h3>
          <xrm-step-inputs [doc]="doc()" [kinds]="kinds()" [names]="names()" [node]="chosen.node.id" (connect)="connect($event)" (disconnect)="canvas().exec({ op: 'remove', path: '/edges/' + $event })" (picked)="canvas().reveal($event)" />
        }
      </fieldset>
      @if (!readonly()) {
        <div><button type="button" class="btn" data-testid="flow-remove" (click)="canvas().removeChosen()"><i class="las la-trash" aria-hidden="true"></i>{{ 'flowDesigner.removeStep' | translate }}</button></div>
      }
      <details class="more" data-testid="flow-technical">
        <summary>{{ 'flowDesigner.technical' | translate }}</summary>
        <div class="with-buttons"><span class="hint grow">{{ 'flowDesigner.stepId' | translate }}: <code dir="ltr">{{ chosen.node.id }}</code></span><base-copy [text]="chosen.node.id" /></div>
        <label class="field"><span>{{ 'flowDesigner.allSettings' | translate }}</span>
          <textarea rows="8" class="mono-input" dir="ltr" spellcheck="false" data-testid="flow-json" [readOnly]="readonly()" [attr.aria-invalid]="broken() || null" [value]="json()" (change)="rewrite($any($event.target).value)"></textarea>
          @if (broken()) { <span class="field-error">{{ 'flowDesigner.badJson' | translate }}</span> }
        </label>
      </details>
    }
    @if (line(); as chosen) {
      <h2>{{ 'flowDesigner.line' | translate }}</h2>
      <dl class="facts" data-testid="flow-line">
        <dt>{{ 'flowDesigner.from' | translate }}</dt><dd><button type="button" class="btn-text" (click)="canvas().reveal(chosen.edge.from_node)">{{ names().get(chosen.edge.from_node) ?? chosen.edge.from_node }}</button></dd>
        @if (words.isWay(chosen.edge.from_port)) { <dt>{{ 'flowDesigner.when' | translate }}</dt><dd>{{ words.way(chosen.edge.from_port) }}</dd> }
        <dt>{{ 'flowDesigner.to' | translate }}</dt><dd><button type="button" class="btn-text" (click)="canvas().reveal(chosen.edge.to_node)">{{ names().get(chosen.edge.to_node) ?? chosen.edge.to_node }}</button></dd>
        <dt>{{ 'flowDesigner.as' | translate }}</dt><dd>{{ words.takes(chosen.edge.to_port) }}</dd>
      </dl>
      @if (!readonly()) {
        <p class="hint">{{ 'flowDesigner.lineHint' | translate }}</p>
        <div><button type="button" class="btn" data-testid="flow-remove" (click)="canvas().removeChosen()"><i class="las la-trash" aria-hidden="true"></i>{{ 'flowDesigner.removeLine' | translate }}</button></div>
      }
    }
    @if (canvas().group(); as group) {
      <h2>{{ 'flowDesigner.group' | translate }}</h2>
      <label class="field"><span>{{ 'graphCanvas.groupLabel' | translate }}</span>
        <input type="text" dir="auto" autocomplete="off" data-testid="flow-group" [readOnly]="readonly()" [value]="group.label" (input)="canvas().renameGroup($any($event.target).value, true)" (blur)="canvas().stack().endTyping()" /></label>
      @if (!readonly()) { <div><button type="button" class="btn" data-testid="flow-ungroup" (click)="canvas().ungroup()">{{ 'graphCanvas.ungroup' | translate }}</button></div> }
    }
    @if (canvas().selectedNodes().length > 1) {
      <h2>{{ 'flowDesigner.several' | translate: { count: canvas().selectedNodes().length, n: format.number(canvas().selectedNodes().length) } }}</h2>
      @if (!readonly()) {
        <p class="hint">{{ 'flowDesigner.severalHint' | translate }}</p>
        <div><button type="button" class="btn" data-testid="flow-remove" (click)="canvas().removeChosen()"><i class="las la-trash" aria-hidden="true"></i>{{ 'flowDesigner.removeSteps' | translate }}</button></div>
      }
    }
  `,
  styles: `
    header { display: grid; gap: .25rem; }
    h2, h3, p { margin: 0; }
    h3 { padding-block-start: .5rem; border-block-start: 1px solid var(--color-line); }
    .more { display: grid; gap: .75rem; }
    .more > summary { font-size: var(--text-label); }
    code { overflow-wrap: anywhere; }
  `,
})
export class FlowSettingsComponent {
  protected readonly words = inject(FlowWords);
  protected readonly format = inject(LocalFormat);
  private readonly lists = inject(FlowLists);
  private readonly entities = inject(EntityService);

  readonly canvas = input.required<GraphCanvasComponent>();
  readonly doc = input.required<GraphDoc>();
  readonly kinds = input.required<readonly GraphNodeKind[]>();
  /** Every step's name. */
  readonly names = input.required<ReadonlyMap<string, string>>();
  /** What is wrong with the chosen step, in words. */
  readonly problems = input<readonly string[]>([]);
  readonly readonly = input(false);

  /** The one step that is chosen, and where its settings are. */
  protected readonly step = computed(() => {
    const ids = this.canvas().selectedNodes();
    const index = ids.length === 1 ? this.doc().nodes.findIndex(node => node.id === ids[0]) : -1;
    return index < 0 ? null : { node: this.doc().nodes[index], path: `/nodes/${index}/config` };
  });
  protected readonly line = computed(() => {
    const index = this.canvas().selectedEdge();
    const edge = index === null ? undefined : this.doc().edges[index];
    return edge ? { edge } : null;
  });
  protected readonly takes = computed(() => !!this.kinds().find(kind => kind.type === this.step()?.node.type)?.inputs.length);
  protected readonly byRule = computed(() => this.step()?.node.config?.['expression'] !== undefined);

  // ── What the settings are about ──────────────────────────────

  /** The type whose fields a step puts values together for. */
  private readonly written = computed(() => { const step = this.step(); return step?.node.type === 'map' ? writesInto(this.doc(), step.node.id) : null; });
  private readonly schema = answerTo(() => this.written(), entity => this.entities.getSchema(entity));

  private readonly around = computed((): Omit<StepScene, 'step' | 'config'> => {
    const step = this.step();
    if (!step) return { entity: null, names: [], targets: [], mails: [] };
    const { node } = step;
    const [doc, before] = [this.doc(), stepsBefore(this.doc(), node.id)];
    const type = node.config?.['entity'] ?? node.config?.['entity_logicalname'];
    return {
      entity: typeof type === 'string' && type ? type : null,
      names: seenBy(doc, node.id).map(name => ({ value: name, label: this.words.holds(name), note: name })),
      targets: this.written() ? ruleFields(this.schema.value()).filter(field => !field.formula).map((field): ComboOption => ({ value: field.name, label: field.label, note: field.name })) : [],
      mails: doc.nodes.filter(one => before.has(one.id) && appOf(one) === 'marketing.send_email').map(one => ({ value: one.id, label: this.names().get(one.id) ?? one.id })),
    };
  });

  protected readonly blocks = computed((): Block[] => {
    const step = this.step();
    if (!step) return [];
    return blocksOf(step.node, this.lists.apps.all()).map(({ step: name, at, all, config }) => ({
      path: step.path + at, all, now: config, scene: { ...this.around(), step: name, config: config ?? {} },
    }));
  });

  protected askedIn({ all, scene }: Block): StepSetting[] { return askedNow(scene.step, all, scene.config); }

  // ── Changing them ────────────────────────────────────────────

  protected change({ path, all, now, scene }: Block, { key, value, typing }: SettingChange): void {
    // A condition without its rule yet is still one that follows a rule.
    const given = value === undefined && scene.step === 'condition' && key === 'expression' ? '' : value;
    const commands = settingCommands(path, now, withSetting(all, now ?? {}, key, given));
    if (commands.length) this.canvas().exec(commands, typing);
  }

  /** A condition compares one value or follows a rule; what belongs to the other way goes. */
  protected decide(rule: boolean): void {
    const step = this.step();
    if (!step || rule === this.byRule()) return;
    const others = Object.fromEntries(Object.entries(step.node.config ?? {}).filter(([key]) => !DECIDES.has(key)));
    this.canvas().exec({ op: 'set', path: step.path, value: rule ? { ...others, expression: '' } : others });
  }

  protected connect({ from, to }: { from: PortRef; to: PortRef }): void { this.canvas().exec(connectCommand(from, to)); }

  /** What was typed there is no settings; it is said until another step is chosen. */
  protected readonly broken = linkedSignal<string | undefined, boolean>({ source: () => this.step()?.node.id, computation: () => false });
  protected readonly json = computed(() => JSON.stringify(this.step()?.node.config ?? {}, null, 2));
  protected rewrite(typed: string): void {
    const step = this.step();
    if (!step) return;
    let config: Config | null = null;
    try { config = configOf(JSON.parse(typed)); } catch { /* It is said below. */ }
    this.broken.set(!config);
    if (config && JSON.stringify(config) !== JSON.stringify(step.node.config)) this.canvas().exec({ op: 'set', path: step.path, value: config });
  }
}
