import { ChangeDetectionStrategy, Component, Injectable, booleanAttribute, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { FieldNames, targetOf } from '@attome/xrm/core/entity/data';
import { FieldPickerComponent, RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { conditionKind } from '@attome/xrm/core/entity/shared';
import { RecordNames } from '@attome/xrm/core/shipped-names';

/** The comparisons there are, in the order the server counts them. A `rule` is a formula. */
export const COMPARISONS = ['is', 'isNot', 'more', 'less', 'atLeast', 'atMost', 'oneOf', 'rule'] as const;
export type Comparison = (typeof COMPARISONS)[number];

/** Which records a right reaches: a field, compared with a value. */
export interface RightCondition { field: string; compare: Comparison; value: unknown }

/** Whoever uses the right, to compare with instead of one certain record: for fields that hold a record of that type. */
export interface Caller { token: string; type: string; label: string }

/** A condition of a right as a sentence: "Status is Open", "Owner is the person themself". */
@Injectable({ providedIn: 'root' })
export class RightConditionWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(FieldNames);
  private readonly records = inject(RecordNames);

  of(entity: string, { field: path, compare, value }: RightCondition, callers: readonly Caller[] = []): string {
    if (compare === 'rule') return String(value);
    const [near, far] = path.split('.');
    const nearField = this.names.field(entity, near);
    const farType = far && nearField ? targetOf(nearField) : null;
    const [type, name] = far ? [farType ?? '', far] : [entity, near];
    const label = path === 'id' ? this.lang.translate('rights.condition.itself') : far ? `${this.names.of(entity, near)} › ${this.names.of(type, far)}` : this.names.of(type, name);
    const values = (Array.isArray(value) ? value : [value]).map(one => this.value(type, name, one, callers));
    return `${label} ${this.lang.translate(`rights.compare.${compare}`)} ${this.format.list(values, true)}`;
  }

  private value(type: string, name: string, value: unknown, callers: readonly Caller[]): string {
    const caller = callers.find(one => one.token === value);
    if (caller) return caller.label;
    if (typeof value === 'boolean') return this.lang.translate(value ? 'ui.yes' : 'ui.no');
    const field = this.names.field(type, name);
    const kind = field ? conditionKind(field) : 'text';
    const target = name === 'id' ? type : field && targetOf(field);
    if (target) return this.records.record(target, String(value)) || this.lang.translate('names.unnamed');
    if (kind === 'choice') return this.names.choice(type, name, String(value));
    if (typeof value === 'number') return this.format.number(value);
    return kind === 'day' || kind === 'moment' ? this.format.day(String(value)) : String(value);
  }
}

/**
 * Only the records one right reaches, one condition under another. Adding and
 * taking away is up to the page: at once at the server, or with the rest of
 * what it saves. What was being added is put away once the list has it.
 */
@Component({
  selector: 'xrm-right-conditions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FieldPickerComponent, RecordPickerComponent, TranslatePipe],
  host: { class: 'field-stack' },
  template: `
    @if (conditions().length) {
      <ul class="row-list">
        @for (one of conditions(); track $index) {
          <li data-condition><span class="row-text" dir="auto">{{ says.of(entity(), one, callers()) }}</span>
            <button type="button" class="icon-btn icon-btn-small" [attr.data-drop]="$index" [disabled]="busy()" [attr.aria-label]="'rights.condition.remove' | translate: { text: says.of(entity(), one, callers()) }" (click)="removed.emit($index)"><i class="las la-times" aria-hidden="true"></i></button></li>
        }
      </ul>
    }
    @if (conditions().length < most()) {
      @if (adding()) {
        <fieldset class="bare field-stack">
          <legend class="visually-hidden">{{ 'rights.condition.add' | translate }}</legend>
          <div class="field"><label [for]="box + '-field'">{{ 'rights.condition.field' | translate }}</label>
            <xrm-field-picker required [entity]="entity()" [inputId]="box + '-field'" testId="condition-field" [value]="name()" (valueChange)="pick($event)" /></div>
          @if (field(); as one) {
            <div class="form-row-2">
              <label class="field"><span>{{ 'rights.condition.compare' | translate }}</span>
                <select data-compare (change)="compare.set($any($event.target).value)">
                  @for (way of ways(); track way) { <option [value]="way" [selected]="compare() === way">{{ 'rights.compare.' + way | translate }}</option> }
                </select></label>
              @switch (kind()) {
                @case ('record') {
                  <label class="field"><span>{{ 'rights.condition.value' | translate }}</span>
                    <select data-who (change)="value.set($any($event.target).value)">
                      <option value="" [selected]="!caller()">{{ 'rights.condition.certain' | translate }}</option>
                      @for (who of offered(); track who.token) { <option [value]="who.token" [selected]="value() === who.token">{{ who.label }}</option> }
                    </select></label>
                }
                @case ('yes-no') {
                  <label class="field"><span>{{ 'rights.condition.value' | translate }}</span>
                    <select data-value (change)="value.set($any($event.target).value)">
                      <option value="" disabled [selected]="!value()"></option>
                      @for (answer of ['true', 'false']; track answer) { <option [value]="answer" [selected]="value() === answer">{{ (answer === 'true' ? 'ui.yes' : 'ui.no') | translate }}</option> }
                    </select></label>
                }
                @case ('choice') {
                  <label class="field"><span>{{ 'rights.condition.value' | translate }}</span>
                    <select data-value (change)="value.set($any($event.target).value)">
                      <option value="" disabled [selected]="!value()"></option>
                      @for (choice of names.choices(entity(), one.name) ?? []; track choice) { <option [value]="choice" [selected]="value() === choice">{{ names.choice(entity(), one.name, choice) }}</option> }
                    </select></label>
                }
                @default {
                  <label class="field"><span>{{ 'rights.condition.value' | translate }}</span>
                    <input data-value dir="auto" [type]="kind() === 'number' && compare() !== 'oneOf' ? 'number' : kind() === 'day' || kind() === 'moment' ? 'date' : 'text'" step="any" [value]="value()" (input)="value.set($any($event.target).value)" />
                    @if (compare() === 'oneOf') { <span class="hint">{{ 'rights.condition.commas' | translate }}</span> }</label>
                }
              }
            </div>
            @if (kind() === 'record' && !caller() && target(); as type) {
              <div class="field"><label [for]="box + '-record'">{{ 'rights.condition.record' | translate }}</label>
                <xrm-record-picker required [entity]="type" [inputId]="box + '-record'" testId="condition-record" [value]="value() || null" (valueChange)="value.set($event ?? '')" /></div>
            }
          }
          <div class="btn-row-inline">
            <button type="button" class="btn btn-sm" data-add-condition [disabled]="busy() || !field() || !value()" (click)="add()">{{ 'rights.condition.keep' | translate }}</button>
            <button type="button" class="btn-text" (click)="close()">{{ 'work.keep' | translate }}</button>
          </div>
        </fieldset>
      } @else {
        <button type="button" class="btn-text" data-new-condition (click)="adding.set(true)"><i class="las la-plus" aria-hidden="true"></i>{{ 'rights.condition.add' | translate }}</button>
      }
    }
  `,
  styles: '.btn-text { justify-self: start; } .row-list { padding: 0; }',
})
export class RightConditionsComponent {
  private static last = 0;
  protected readonly names = inject(FieldNames);
  protected readonly says = inject(RightConditionWords);

  /** The record type the right is about. */
  readonly entity = input.required<string>();
  readonly conditions = input.required<readonly RightCondition[]>();
  readonly callers = input<readonly Caller[]>([]);
  readonly most = input(3);
  readonly busy = input(false, { transform: booleanAttribute });
  readonly added = output<RightCondition>();
  /** Which one, counted from nought. */
  readonly removed = output<number>();

  protected readonly box = `condition-${++RightConditionsComponent.last}`;
  protected readonly adding = signal(false);
  protected readonly name = signal<string | null>(null);
  protected readonly compare = signal<Comparison>('is');
  protected readonly value = signal('');
  protected readonly field = computed(() => { const name = this.name(); return name ? this.names.field(this.entity(), name) : undefined; });
  protected readonly kind = computed(() => { const field = this.field(); return field ? conditionKind(field) : 'text'; });
  protected readonly target = computed(() => { const field = this.field(); return field ? targetOf(field) : null; });
  protected readonly offered = computed(() => this.callers().filter(who => who.type === this.target()));
  protected readonly caller = computed(() => this.offered().some(who => who.token === this.value()));
  protected readonly ways = computed<readonly Comparison[]>(() => {
    const kind = this.kind();
    if (kind === 'yes-no' || (kind === 'record' && this.caller())) return ['is'];
    if (kind === 'number' || kind === 'day' || kind === 'moment') return ['is', 'isNot', 'more', 'less', 'atLeast', 'atMost'];
    return kind === 'text' ? ['is', 'isNot', 'oneOf'] : ['is', 'isNot'];
  });
  private readonly count = computed(() => this.conditions().length);

  constructor() {
    effect(() => {
      this.count();
      untracked(() => this.close());
    });
  }

  protected pick(name: string | null): void {
    this.name.set(name);
    this.compare.set('is');
    this.value.set('');
  }

  protected close(): void {
    this.adding.set(false);
    this.pick(null);
  }

  protected add(): void {
    const name = this.name();
    if (!name || !this.value()) return;
    const compare = this.ways().includes(this.compare()) ? this.compare() : 'is';
    this.added.emit({ field: name, compare, value: this.toSend(compare) });
  }

  private toSend(compare: Comparison): unknown {
    const [kind, value] = [this.kind(), this.value()];
    const one = (text: string) => (kind === 'number' ? Number(text) : kind === 'yes-no' ? text === 'true' : text);
    return compare === 'oneOf' ? value.split(',').map(text => text.trim()).filter(Boolean).map(one) : one(value);
  }
}
