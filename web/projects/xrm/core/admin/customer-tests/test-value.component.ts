import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { RuleValueComponent, ruleFields } from '@attome/xrm/core/admin/conditions';
import { EntityService } from '@attome/xrm/core/entity/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON } from '@attome/xrm/core/shipped-names';

import type { Held, TestRecord } from './customer-test.model';

/** Whoever runs the test, as the server knows them in a link. */
const RUNNER = '@caller';
const NO_RECORDS: readonly TestRecord[] = [];

/** The record of the test a link names, or null when it names none. Pure. */
export function namedIn(value: unknown): string | null {
  const name = typeof value === 'object' && value !== null ? (value as { $ref?: unknown }).$ref : null;
  return typeof name === 'string' ? name : null;
}

/** One field of a record in a test and what it holds, entered the way that field is; a link may lead to another record of the test. */
@Component({
  selector: 'xrm-test-value',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RecordPickerComponent, RuleValueComponent, TranslatePipe],
  template: `
    <select data-part="field" [attr.aria-label]="'customerTestsPage.field' | translate" [disabled]="!entity()" (change)="heldChange.emit({ field: $any($event.target).value, value: null })">
      <option value="" [selected]="!held().field">{{ 'customerTestsPage.pickField' | translate }}</option>
      @for (one of fields(); track one.name) { <option [value]="one.name" [selected]="one.name === held().field">{{ one.label }}</option> }
      @if (held().field && !field()) { <option [value]="held().field" selected>{{ held().field }}</option> }
    </select>
    @if (field(); as known) {
      @if (known.target; as target) {
        <select data-part="link" [attr.aria-label]="'customerTestsPage.value' | translate" (change)="lead($any($event.target).value)">
          <option value="" [selected]="!leads()">{{ 'customerTestsPage.nothing' | translate }}</option>
          @if (linked() && target === person) { <option [value]="runner" [selected]="leads() === runner">{{ 'customerTestsPage.runner' | translate }}</option> }
          @for (one of fitting(); track one.name) { <option [value]="one.name" [selected]="leads() === one.name">{{ one.name }}</option> }
          <option value="?" [selected]="leads() === '?'">{{ 'customerTestsPage.existing' | translate }}</option>
        </select>
        @if (leads() === '?') { <xrm-record-picker [entity]="target" [label]="'customerTestsPage.value' | translate" [value]="id()" (valueChange)="put($event)" /> }
      } @else {
        <xrm-rule-value [field]="known" [value]="held().value" [label]="'customerTestsPage.value' | translate" (changed)="put($event)" />
      }
    } @else if (held().field) {
      <code class="muted">{{ raw() }}</code>
    }
  `,
  styles: `
    :host { display: flex; flex: 1 1 20rem; flex-wrap: wrap; align-items: center; gap: .5rem; min-inline-size: 0; }
    :host > :is(select, xrm-rule-value, xrm-record-picker) { flex: 1 1 10rem; inline-size: auto; min-inline-size: 0; }
    code { overflow-wrap: anywhere; }
  `,
})
export class TestValueComponent {
  private readonly entities = inject(EntityService);

  readonly entity = input.required<string>();
  readonly held = input.required<Held>();
  /** The test's own records a link may lead to; null where a link must be a record that exists. */
  readonly records = input<readonly TestRecord[] | null>(null);
  readonly heldChange = output<Held>();

  protected readonly person = PERSON;
  protected readonly runner = RUNNER;
  private readonly schema = answerTo(() => this.entity() || null, entity => this.entities.getSchema(entity));
  protected readonly fields = computed(() => ruleFields(this.schema.value()));
  protected readonly field = computed(() => this.fields().find(({ name }) => name === this.held().field));
  protected readonly linked = computed(() => this.records() !== null);
  protected readonly fitting = computed(() => (this.records() ?? NO_RECORDS).filter(({ entity }) => entity === this.field()?.target));
  /** Where a link leads: a record of the test by its name, `?` for one that exists, or nowhere. */
  protected readonly leads = linkedSignal(() => { const { value } = this.held(); return namedIn(value) ?? (value ? '?' : ''); });
  protected readonly id = computed(() => { const { value } = this.held(); return typeof value === 'string' ? value : null; });
  /** The value of a field that is not offered here, as it is kept. */
  protected readonly raw = computed(() => JSON.stringify(this.held().value));

  protected lead(to: string): void {
    this.leads.set(to);
    if (to !== '?') this.put(to ? { $ref: to } : null);
  }

  protected put(value: unknown): void { this.heldChange.emit({ field: this.held().field, value: value ?? null }); }
}
