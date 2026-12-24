import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import {
  BusinessRuleOp, ConditionAll, ConditionAny, ConditionExpression, ConditionLeaf, ConditionTree, OPS_BY_KIND, isConditionAll, isConditionAny,
  isConditionExpression, isConditionLeaf, opTakesList, opTakesNoValue,
} from '@attome/xrm/core/admin/data';
import { ExpressionEditorComponent } from '@attome/xrm/core/admin/expression-editor';
import { RuleField, RuleValueComponent } from './rule-value.component';

/** How deep groups may stand in each other, the outermost included (`MAX_TREE_DEPTH`). */
export const MAX_CONDITION_DEPTH = 4;

export type ConditionGroup = ConditionAll | ConditionAny;

/**
 * One group of conditions on a record: a field, how it is compared and with
 * what; groups inside it; and formulas the server works out. It keeps nothing
 * itself: every change is a new group in `groupChange`.
 */
@Component({
  selector: 'xrm-condition-group',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ExpressionEditorComponent, RuleValueComponent, TranslatePipe],
  host: { '[class.nested]': 'depth() > 1' },
  template: `
    @if (children().length > 1 || depth() > 1) {
      <div class="btn-row-inline">
        <div class="seg" role="group" [attr.aria-label]="'conditions.match' | translate">
          @for (one of modes; track one) {
            <button type="button" [attr.data-match]="one" [attr.aria-pressed]="mode() === one" (click)="setMode(one)">{{ 'conditions.' + one | translate }}</button>
          }
        </div>
        @if (depth() > 1) {
          <button type="button" class="icon-btn" [attr.aria-label]="'conditions.removeGroup' | translate" (click)="removeGroup.emit()"><i class="las la-trash" aria-hidden="true"></i></button>
        }
      </div>
    }
    @if (children().length) {
      <ul>
        @for (child of children(); track $index; let at = $index) {
          <li [attr.data-wrong]="wrong(childPath(at)) ? '' : null">
            @if (asLeaf(child); as leaf) {
              @let field = fieldOf(leaf.field);
              <div class="line">
                <select data-part="field" [attr.aria-label]="'conditions.field' | translate" (change)="setField(at, leaf, $any($event.target).value)">
                  @if (!field) { <option [value]="leaf.field" selected>{{ leaf.field }}</option> }
                  @for (one of fields(); track one.name) { <option [value]="one.name" [selected]="one.name === leaf.field">{{ one.label }}</option> }
                </select>
                <select data-part="operator" [attr.aria-label]="'conditions.operator' | translate" (change)="setOp(at, leaf, $any($event.target).value)">
                  @for (op of opsFor(leaf); track op) { <option [value]="op" [selected]="op === leaf.op">{{ 'conditions.op.' + op | translate }}</option> }
                </select>
                @if (!takesNoValue(leaf.op)) {
                  <xrm-rule-value [field]="field" [value]="leaf.value" [many]="takesList(leaf.op)"
                                  [label]="(takesList(leaf.op) ? 'conditions.values' : 'conditions.value') | translate" (changed)="setValue(at, leaf, $event)" />
                }
                <button type="button" class="icon-btn" [attr.aria-label]="'conditions.remove' | translate" (click)="removeChild(at)"><i class="las la-times" aria-hidden="true"></i></button>
              </div>
            } @else if (asGroup(child); as nested) {
              <xrm-condition-group [group]="nested" [fields]="fields()" [entity]="entity()" [depth]="depth() + 1" [formulas]="formulas()" [path]="childPath(at)" [issuePaths]="issuePaths()"
                                   (groupChange)="updateChild(at, $event)" (removeGroup)="removeChild(at)" />
            } @else if (asExpression(child); as formula) {
              <div class="line">
                <span class="formula">
                  <xrm-expression-editor [entity]="entity()" [rows]="2" [preview]="false" [value]="formula.expression" [label]="'conditions.formula' | translate"
                                         [placeholder]="'conditions.formulaExample' | translate" (valueChange)="updateChild(at, { expression: $event })" />
                  <span class="hint">{{ 'conditions.formulaHint' | translate }}</span>
                </span>
                <button type="button" class="icon-btn" [attr.aria-label]="'conditions.remove' | translate" (click)="removeChild(at)"><i class="las la-times" aria-hidden="true"></i></button>
              </div>
            }
          </li>
        }
      </ul>
    } @else { <p class="muted">{{ 'conditions.always' | translate }}</p> }
    <div class="btn-row-inline">
      <button type="button" class="btn btn-sm" data-add="condition" [disabled]="!fields().length" (click)="addLeaf()"><i class="las la-plus" aria-hidden="true"></i>{{ 'conditions.add' | translate }}</button>
      @if (canNest()) {
        <button type="button" class="btn btn-sm" data-add="group" [disabled]="!fields().length" (click)="addGroup()"><i class="las la-plus" aria-hidden="true"></i>{{ 'conditions.addGroup' | translate }}</button>
      }
      @if (formulas()) {
        <button type="button" class="btn btn-sm" data-add="formula" data-advanced (click)="addExpression()"><i class="las la-plus" aria-hidden="true"></i>{{ 'conditions.addFormula' | translate }}</button>
      }
    </div>
  `,
  styles: `
    :host { display: grid; gap: .75rem; }
    :host(.nested) { padding-inline-start: .75rem; border-inline-start: 2px solid var(--color-border); }
    ul { display: grid; gap: .75rem; margin: 0; padding: 0; list-style: none; }
    p { margin: 0; }
    .line { display: flex; flex-wrap: wrap; align-items: start; gap: .5rem; }
    .line > :is(select, xrm-rule-value) { flex: 1 1 10rem; inline-size: auto; }
    .formula { flex: 1 1 16rem; min-inline-size: 0; }
    li[data-wrong] { padding-inline-start: .75rem; border-inline-start: 2px solid var(--color-danger); }
  `,
})
export class ConditionGroupComponent {
  readonly group = input.required<ConditionGroup>();
  readonly fields = input.required<readonly RuleField[]>();
  /** The record type a formula reads, for its editor. */
  readonly entity = input('');
  /** 1 for the outermost group. */
  readonly depth = input(1);
  /** Whether formulas can be added: only where the server works the condition out. */
  readonly formulas = input(true);
  /** Where this group stands in the whole (`condition`, `condition.all[1]`), as faults name it. */
  readonly path = input('condition');
  readonly issuePaths = input<readonly string[]>([]);

  readonly groupChange = output<ConditionGroup>();
  /** A group inside another asks to be taken out. */
  readonly removeGroup = output<void>();

  protected readonly modes = ['all', 'any'] as const;
  readonly mode = computed<'all' | 'any'>(() => (isConditionAny(this.group()) ? 'any' : 'all'));
  readonly children = computed<readonly ConditionTree[]>(() => {
    const group = this.group();
    return isConditionAny(group) ? group.any : group.all;
  });
  readonly canNest = computed(() => this.depth() < MAX_CONDITION_DEPTH);

  protected asLeaf(node: ConditionTree): ConditionLeaf | null { return isConditionLeaf(node) ? node : null; }
  protected asGroup(node: ConditionTree): ConditionGroup | null { return isConditionAll(node) || isConditionAny(node) ? node : null; }
  protected asExpression(node: ConditionTree): ConditionExpression | null { return !isConditionLeaf(node) && isConditionExpression(node) ? node : null; }

  protected childPath(at: number): string { return `${this.path()}.${this.mode()}[${at}]`; }
  protected wrong(path: string): boolean { return this.issuePaths().some(one => one === path || one.startsWith(`${path}.`)); }
  protected fieldOf(name: string): RuleField | undefined { return this.fields().find(field => field.name === name); }
  protected takesNoValue(op: BusinessRuleOp): boolean { return opTakesNoValue(op); }
  protected takesList(op: BusinessRuleOp): boolean { return opTakesList(op); }

  opsFor(leaf: ConditionLeaf): readonly BusinessRuleOp[] {
    const kind = this.fieldOf(leaf.field)?.kind;
    return kind ? OPS_BY_KIND[kind] : [leaf.op];
  }

  setMode(mode: 'all' | 'any'): void {
    if (mode !== this.mode()) this.groupChange.emit(mode === 'any' ? { any: [...this.children()] } : { all: [...this.children()] });
  }

  addLeaf(): void {
    const field = this.fields().at(0);
    if (field) this.replace([...this.children(), newLeaf(field)]);
  }

  addGroup(): void {
    const field = this.fields().at(0);
    if (field && this.canNest()) this.replace([...this.children(), { any: [newLeaf(field)] }]);
  }

  addExpression(): void { this.replace([...this.children(), { expression: '' }]); }

  removeChild(at: number): void { this.replace(this.children().filter((_, i) => i !== at)); }

  updateChild(at: number, node: ConditionTree): void { this.replace(this.children().map((one, i) => (i === at ? node : one))); }

  setField(at: number, leaf: ConditionLeaf, name: string): void {
    const field = this.fieldOf(name);
    if (field) this.updateChild(at, newLeaf(field, leaf.op));
  }

  /** The value stays as long as it still fits. */
  setOp(at: number, { field, op: before, value }: ConditionLeaf, op: BusinessRuleOp): void {
    const fits = !opTakesNoValue(op) && opTakesList(op) === opTakesList(before);
    this.updateChild(at, withValue({ field, op }, fits ? value : undefined));
  }

  setValue(at: number, leaf: ConditionLeaf, value: unknown): void { this.updateChild(at, withValue(leaf, value)); }

  private replace(children: ConditionTree[]): void { this.groupChange.emit(this.mode() === 'any' ? { any: children } : { all: children }); }
}

function newLeaf({ name, kind }: RuleField, before?: BusinessRuleOp): ConditionLeaf {
  const ops: readonly BusinessRuleOp[] = kind ? OPS_BY_KIND[kind] : ['eq'];
  const op = before && ops.includes(before) ? before : ops[0];
  return withValue({ field: name, op }, kind === 'bool' && op === 'eq' ? true : undefined);
}

function withValue({ field, op }: ConditionLeaf, value: unknown): ConditionLeaf {
  return value === undefined ? { field, op } : { field, op, value };
}
