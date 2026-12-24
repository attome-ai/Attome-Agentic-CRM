import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, ModalComponent } from '@attome/base/ui';
import { humanise } from '@attome/xrm/core/admin/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';

/** One drafted entity's decision, as `model.draft`'s plan gives it (AD1-T1). */
export interface DraftStep {
  entity: string;
  decision: 'create' | 'extend' | 'reuse' | 'ask';
  base?: string;
  existing?: string;
  question?: string;
  add_attributes: string[];
  ask_attributes: { attribute: string; near: string }[];
}

/** One build-tool call the plan makes. */
export interface DraftCall {
  action: string;
  args: Record<string, unknown>;
}

/** What `model.draft` answers. */
export interface DraftResult {
  plan: DraftStep[];
  calls: DraftCall[];
  findings: { entity: string; attribute: string | null; code: string; message: string }[];
}

const ENTITY_CREATE = 'model.entity.create';
const DIAGRAM_WIDTH = 900;

/** A node of the draft's diagram. */
export interface DraftNode {
  logicalname: string;
  label: string;
  /** `proposed` for a drafted entity, `base` for the library entity it extends or reuses. */
  role: 'proposed' | 'base';
  x: number;
  y: number;
}

/** An edge from a drafted entity to the entity it extends or reuses. */
export interface DraftEdge {
  from: string;
  to: string;
  kind: 'extends' | 'reuses';
}

export interface DraftDiagram {
  nodes: DraftNode[];
  edges: DraftEdge[];
  width: number;
  height: number;
}
const ROW = 90;
const TOP = 40;

/** The key a rejected entity or attribute is kept under. Pure. */
export function entityKey(entity: string): string {
  return `entity:${entity}`;
}

export function attributeKey(entity: string, attribute: string): string {
  return `attribute:${entity}.${attribute}`;
}

/** The step a call belongs to. Pure. */
function stepOf(result: DraftResult, call: DraftCall): DraftStep | undefined {
  const target = String(call.args['entity'] ?? call.args['logicalname'] ?? '');
  return result.plan.find(s =>
    call.action === ENTITY_CREATE
      ? s.entity === target
      : s.entity === target || (s.decision === 'reuse' && s.existing === target));
}

/**
 * The calls left once the person rejected `rejected` (entities and
 * attributes by [`entityKey`] / [`attributeKey`]): a rejected entity takes
 * its attributes with it. Pure.
 */
export function acceptedCalls(result: DraftResult, rejected: ReadonlySet<string>): DraftCall[] {
  return result.calls.filter(call => {
    const step = stepOf(result, call);
    if (!step || rejected.has(entityKey(step.entity))) return false;
    if (call.action === ENTITY_CREATE) return true;
    return !rejected.has(attributeKey(step.entity, String(call.args['logicalname'] ?? '')));
  });
}

/**
 * The draft as a diagram: the proposed entities in a row, and below them the
 * library entities they extend or reuse, joined by an edge. In a
 * right-to-left language every x is mirrored. Pure.
 */
export function layoutDraft(result: DraftResult, rtl: boolean): DraftDiagram {
  const steps = result.plan;
  const span = (count: number) => DIAGRAM_WIDTH / (count + 1);
  const x = (logical: number) => (rtl ? DIAGRAM_WIDTH - logical : logical);
  const nodes: DraftNode[] = steps.map((s, i) => ({
    logicalname: s.entity,
    label: s.entity,
    role: 'proposed' as const,
    x: x(span(steps.length) * (i + 1)),
    y: TOP,
  }));
  const targets = [...new Set(steps.map(s => s.base ?? s.existing).filter((t): t is string => !!t))];
  targets.forEach((t, i) => nodes.push({
    logicalname: t,
    label: t,
    role: 'base' as const,
    x: x(span(targets.length) * (i + 1)),
    y: TOP + ROW,
  }));
  const edges: DraftEdge[] = steps
    .filter(s => s.base || s.existing)
    .map(s => ({
      from: s.entity,
      to: (s.base ?? s.existing) as string,
      kind: (s.base ? 'extends' : 'reuses') as DraftEdge['kind'],
    }));
  return { nodes, edges, width: DIAGRAM_WIDTH, height: TOP + ROW * 2 };
}

const DECISION_KEYS: Record<DraftStep['decision'], string> = {
  create: 'dataModel.decision_create',
  extend: 'dataModel.decision_extend',
  reuse: 'dataModel.decision_reuse',
  ask: 'dataModel.decision_ask',
};

/**
 * AD1-T2: what AI drafted from a description, reviewed before anything is
 * made: the drafted record types drawn above the ones they extend or add to,
 * each record type and field kept or left out, then the kept ones made one by
 * one (in the changeset the tab works in). `closed` says whether anything was
 * made.
 */
@Component({
  selector: 'xrm-draft-review',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ModalComponent, TranslatePipe],
  styles: `
    svg { display: block; inline-size: 100%; min-inline-size: 40rem; }
    .dr-map { overflow-x: auto; }
    rect { fill: var(--color-bg-alt); stroke: var(--color-border); }
    [data-role='proposed'] rect { fill: var(--color-accent-soft); stroke: var(--color-accent); }
    text { fill: var(--color-text-primary); font-size: var(--text-label); font-weight: 500; dominant-baseline: central; text-anchor: middle; }
    line { stroke: var(--color-text-secondary); }
    line[data-kind='extends'] { stroke-dasharray: 5 4; }
    [data-left-out] { opacity: .5; }
    .dr-fields { display: flex; flex-wrap: wrap; gap: .25rem 1rem; }
  `,
  template: `
    <base-modal wide [open]="true" [heading]="'dataModel.draftTitle' | translate" testId="draft-review" (closed)="closed.emit(applied() > 0)">
      <div class="field-stack">
        <form id="draft-model" class="field-stack" (submit)="$event.preventDefault(); draft()">
          <label class="field">
            <span>{{ 'dataModel.draftDescribe' | translate }}</span>
            <textarea rows="3" dir="auto" data-testid="draft-description" [value]="description()" (input)="description.set($any($event.target).value)"></textarea>
          </label>
        </form>
        @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
        @if (applied() > 0) {
          <p class="notice" data-tone="good" role="status" data-testid="draft-applied"><i class="las la-check-circle" aria-hidden="true"></i>{{ 'dataModel.applied' | translate: { count: applied(), n: format.number(applied()) } }}</p>
        }
        @if (busy() && !result()) { <base-message kind="loading" [rows]="3" /> }
        @if (result(); as r) {
          @if (diagram(); as d) {
            <div class="dr-map">
              <svg data-testid="draft-svg" [attr.viewBox]="'0 0 ' + d.width + ' ' + d.height" role="img" [attr.aria-label]="'dataModel.draftDiagram' | translate">
                @for (edge of d.edges; track edge.from + edge.to) {
                  @if (pos(d, edge.from); as a) { @if (pos(d, edge.to, 'base'); as b) {
                    <line [attr.data-kind]="edge.kind" [attr.x1]="a.x" [attr.y1]="a.y" [attr.x2]="b.x" [attr.y2]="b.y" />
                  } }
                }
                @for (node of d.nodes; track node.role + node.logicalname) {
                  <g data-testid="draft-node" [attr.data-role]="node.role" [attr.data-name]="node.logicalname" [attr.data-left-out]="isRejected(entityKey(node.logicalname)) || null">
                    <rect [attr.x]="node.x - 80" [attr.y]="node.y - 18" width="160" height="36" rx="8" />
                    <text [attr.x]="node.x" [attr.y]="node.y">{{ node.role === 'base' ? names.label(node.logicalname) : node.label }}</text>
                  </g>
                }
              </svg>
            </div>
          }
          <ul class="row-list">
            @for (step of r.plan; track step.entity) {
              <li data-testid="draft-step" [attr.data-entity]="step.entity">
                <div class="row-text">
                  <label class="checkbox-row">
                    <input type="checkbox" [checked]="!isRejected(entityKey(step.entity)) && step.decision !== 'ask'" [disabled]="step.decision === 'ask'" (change)="toggle(entityKey(step.entity))" />
                    <strong>{{ labelOf(step) }}</strong>
                    <span class="badge" [attr.data-tone]="step.decision === 'ask' ? 'warning' : 'info'">{{ decisionKey(step.decision) | translate: { target: names.label(step.base ?? step.existing ?? '') } }}</span>
                  </label>
                  @if (step.question) { <span class="row-note">{{ step.question }}</span> }
                  <div class="dr-fields">
                    @for (field of step.add_attributes; track field) {
                      <label class="checkbox-row">
                        <input type="checkbox" [checked]="!isRejected(attributeKey(step.entity, field))" [disabled]="isRejected(entityKey(step.entity)) || step.decision === 'ask'" (change)="toggle(attributeKey(step.entity, field))" />
                        {{ fieldLabel(step, field) }}
                      </label>
                    }
                  </div>
                  @for (near of step.ask_attributes; track near.attribute) {
                    <span class="row-note">{{ 'dataModel.nearAttribute' | translate: { attribute: near.attribute, near: near.near } }}</span>
                  }
                </div>
              </li>
            }
          </ul>
        }
      </div>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit(applied() > 0)">{{ (applied() > 0 ? 'ui.close' : 'work.keep') | translate }}</button>
        <button type="submit" form="draft-model" [class]="result() ? 'btn' : 'btn-primary'" data-testid="draft-run" [disabled]="busy() || !description().trim()">{{ (result() ? 'dataModel.draftAgain' : 'dataModel.draftButton') | translate }}</button>
        @if (result()) {
          <button type="button" class="btn-primary" data-testid="draft-apply" [disabled]="busy() || !accepted().length" (click)="apply()">{{ 'dataModel.apply' | translate: { count: accepted().length, n: format.number(accepted().length) } }}</button>
        }
      </ng-container>
    </base-modal>
  `,
})
export class DraftReviewComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);
  protected readonly names = inject(EntityNames);

  /** The dialog closed; `true` when something was made. */
  readonly closed = output<boolean>();

  readonly description = signal('');
  readonly result = signal<DraftResult | null>(null);
  readonly rejected = signal<ReadonlySet<string>>(new Set());
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly applied = signal(0);

  readonly accepted = computed(() => {
    const r = this.result();
    return r ? acceptedCalls(r, this.rejected()) : [];
  });
  readonly diagram = computed(() => {
    const r = this.result();
    return r ? layoutDraft(r, this.lang.isRtl()) : null;
  });

  readonly entityKey = entityKey;
  readonly attributeKey = attributeKey;

  decisionKey(decision: DraftStep['decision']): string {
    return DECISION_KEYS[decision];
  }

  pos(d: DraftDiagram, name: string, role: DraftNode['role'] = 'proposed'): DraftNode | undefined {
    return d.nodes.find(node => node.logicalname === name && node.role === role);
  }

  /** What a drafted record type will be called. */
  labelOf(step: DraftStep): string {
    return this.nameIn(call => call.action === ENTITY_CREATE && call.args['logicalname'] === step.entity) ?? this.names.label(step.entity);
  }

  fieldLabel(step: DraftStep, field: string): string {
    return this.nameIn(call => call.action !== ENTITY_CREATE && call.args['logicalname'] === field
      && (call.args['entity'] === step.entity || call.args['entity'] === step.existing)) ?? humanise(field);
  }

  private nameIn(is: (call: DraftCall) => boolean): string | null {
    const name = this.result()?.calls.find(is)?.args['name'];
    return typeof name === 'string' && name ? name : null;
  }

  isRejected(key: string): boolean {
    return this.rejected().has(key);
  }

  toggle(key: string): void {
    const next = new Set(this.rejected());
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.rejected.set(next);
  }

  draft(): void {
    this.busy.set(true);
    this.error.set(null);
    this.applied.set(0);
    this.sdk.post<{ result: DraftResult }>('/api/v1/actions/model.draft/invoke', {
      body: { args: { description: this.description().trim() } },
    }).subscribe({
      next: outcome => {
        this.busy.set(false);
        this.rejected.set(new Set());
        this.result.set(outcome.result);
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }

  /** Makes the accepted calls one by one, stopping at the first refusal. */
  apply(): void {
    const calls = this.accepted();
    this.busy.set(true);
    this.error.set(null);
    this.applied.set(0);
    const next = (i: number): void => {
      if (i >= calls.length) {
        this.busy.set(false);
        return;
      }
      this.sdk.post(`/api/v1/actions/${calls[i].action}/invoke`, {
        body: { args: calls[i].args, confirm: true },
      }).subscribe({
        next: () => {
          this.applied.set(i + 1);
          next(i + 1);
        },
        error: (e: ApiError) => {
          this.busy.set(false);
          this.error.set(this.lang.errorText(e));
        },
      });
    };
    next(0);
  }
}
