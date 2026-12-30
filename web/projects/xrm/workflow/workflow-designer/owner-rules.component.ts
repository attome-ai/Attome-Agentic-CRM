import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { RuleValueComponent, ruleFields } from '@attome/xrm/core/admin/conditions';
import { EntityService } from '@attome/xrm/core/entity/data';
import { FieldPickerComponent, RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';

/** Whoever `user` names gets the records whose `field` holds `equals`. */
interface OwnerRule { readonly field?: string; readonly equals?: unknown; readonly user?: string }

/** Who gets which records: from the first rule on, whoever fits. */
@Component({
  selector: 'xrm-owner-rules',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FieldPickerComponent, RecordPickerComponent, RuleValueComponent, TranslatePipe],
  template: `
    @for (rule of list(); track $index; let i = $index) {
      <div class="row" role="group" data-part="rule" [attr.aria-label]="'flowDesigner.owners.rule' | translate: { n: i + 1 }">
        <div class="head"><span class="hint">{{ 'flowDesigner.owners.when' | translate }}</span>
          <button type="button" class="icon-btn icon-btn-small" data-part="remove" [attr.aria-label]="'flowDesigner.owners.remove' | translate: { n: i + 1 }" (click)="remove(i)"><i class="las la-times" aria-hidden="true"></i></button>
        </div>
        <xrm-field-picker required [entity]="entity()" [value]="rule.field ?? null" (valueChange)="put(i, { field: $event ?? undefined, equals: undefined })" />
        <span class="hint">{{ 'flowDesigner.owners.is' | translate }}</span>
        <xrm-rule-value [label]="'flowDesigner.value.label' | translate" [field]="fieldOf(rule)" [value]="rule.equals" (changed)="put(i, { equals: $event })" />
        <span class="hint">{{ 'flowDesigner.owners.goesTo' | translate }}</span>
        <xrm-record-picker required [label]="'flowDesigner.owners.goesTo' | translate" [value]="rule.user ?? null" (valueChange)="put(i, { user: $event ?? undefined })" />
      </div>
    }
    <button type="button" class="btn" data-part="add" [id]="inputId()" (click)="changed.emit([...list(), {}])"><i class="las la-plus" aria-hidden="true"></i>{{ 'flowDesigner.owners.add' | translate }}</button>
  `,
  styles: `
    :host { display: grid; justify-items: start; gap: .75rem; min-inline-size: 0; }
    .row { display: grid; gap: .375rem; inline-size: 100%; padding: .625rem; border: 1px solid var(--color-border); border-radius: var(--radius); }
    .head { display: flex; align-items: center; justify-content: space-between; }
  `,
})
export class OwnerRulesComponent {
  private readonly entities = inject(EntityService);

  readonly rules = input<unknown>();
  readonly entity = input<string | null>(null);
  readonly inputId = input('');
  readonly changed = output<OwnerRule[] | undefined>();

  protected readonly list = computed(() => { const rules = this.rules(); return Array.isArray(rules) ? rules as OwnerRule[] : []; });
  private readonly schema = answerTo(() => this.entity(), entity => this.entities.getSchema(entity));
  private readonly fields = computed(() => ruleFields(this.schema.value()));

  protected fieldOf(rule: OwnerRule) { return this.fields().find(({ name }) => name === rule.field); }

  protected put(at: number, change: OwnerRule): void {
    this.changed.emit(this.list().map((rule, i) => (i === at ? Object.fromEntries(Object.entries({ ...rule, ...change }).filter(([, value]) => value !== undefined)) : rule)));
  }

  protected remove(at: number): void {
    const left = this.list().filter((_, i) => i !== at);
    this.changed.emit(left.length ? left : undefined);
  }
}
