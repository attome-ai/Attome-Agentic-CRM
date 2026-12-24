import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { FieldPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { EntityNames } from '@attome/xrm/core/shipped-names';

import { type FieldSecurityProfileFieldItem, SecurityAdminService } from '../security-admin.service';

/** How a field is shown: in full, partly covered, or in full only on the records that meet a rule. */
export const SHOWN_AS = ['full', 'last4', 'email', 'phone', 'hidden', 'some'] as const;
export type ShownAs = (typeof SHOWN_AS)[number];

/** What a stored right says about seeing: the server calls a value that is covered completely `full`. */
export function shownAs(field: Pick<FieldSecurityProfileFieldItem, 'mask_format' | 'read_condition'>): ShownAs {
  if (field.read_condition) return 'some';
  return field.mask_format === 'full' ? 'hidden' : (SHOWN_AS.find(one => one === field.mask_format) ?? 'full');
}

/** What a profile allows with one field. */
@Component({
  selector: 'xrm-field-right',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FieldPickerComponent, ModalComponent, OutcomeComponent, TranslatePipe, TypePickerComponent],
  template: `
    <base-modal testId="field-right" [open]="true" [heading]="field() ? label() : ('fieldProfiles.addField' | translate)" [lead]="field() ? types.label(field()!.entity_logicalname) : ''" (closed)="closed.emit()">
      <form id="field-right" class="field-stack" (submit)="$event.preventDefault(); save()">
        @if (!field()) {
          <div class="field"><label for="field-right-type">{{ 'fieldProfiles.type' | translate }}</label><xrm-type-picker required inputId="field-right-type" testId="field-right-type" [value]="entity()" (valueChange)="entity.set($event); attribute.set(null)" /></div>
          <div class="field"><label for="field-right-field">{{ 'fieldProfiles.field' | translate }}</label><xrm-field-picker required [entity]="entity()" inputId="field-right-field" testId="field-right-field" [(value)]="attribute" /></div>
        }
        <label class="field"><span>{{ 'fieldProfiles.shown' | translate }}</span>
          <select data-shown (change)="shown.set($any($event.target).value)">
            @for (one of choices; track one) { <option [value]="one" [selected]="shown() === one">{{ 'fieldProfiles.as.' + one | translate }}</option> }
          </select></label>
        @if (shown() === 'some') {
          <label class="field"><span>{{ 'fieldProfiles.rule' | translate }}</span><input required dir="ltr" autocomplete="off" data-rule [value]="rule()" (input)="rule.set($any($event.target).value)" /><span class="hint">{{ 'fieldProfiles.ruleHint' | translate }}</span></label>
        }
        <label class="checkbox-row"><input type="checkbox" data-change [checked]="shown() === 'full' && change()" [disabled]="shown() !== 'full'" (change)="change.set($any($event.target).checked)" />{{ 'fieldProfiles.mayChange' | translate }}</label>
        @if (shown() !== 'full') { <p class="hint">{{ 'fieldProfiles.changeNeedsFull' | translate }}</p> }
        <base-outcome [work]="work" />
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="field-right" class="btn btn-primary" data-save [disabled]="work.busy() || !entity() || !attribute()">{{ 'fieldProfiles.save' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class FieldRightComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly fields = inject(FieldNames);
  protected readonly types = inject(EntityNames);

  readonly profile = input.required<string>();
  /** The right that is changed; without one a field is added. */
  readonly field = input<FieldSecurityProfileFieldItem | null>(null);
  readonly saved = output();
  readonly closed = output();

  protected readonly choices = SHOWN_AS;
  protected readonly entity = linkedSignal(() => this.field()?.entity_logicalname ?? null);
  protected readonly attribute = linkedSignal(() => this.field()?.field_logicalname ?? null);
  protected readonly shown = linkedSignal<ShownAs>(() => { const field = this.field(); return field ? shownAs(field) : 'full'; });
  protected readonly rule = linkedSignal(() => this.field()?.read_condition ?? '');
  protected readonly change = linkedSignal(() => this.field()?.can_update ?? false);
  protected readonly label = computed(() => { const field = this.field(); return field ? this.fields.of(field.entity_logicalname, field.field_logicalname) : ''; });
  protected readonly work = pageWork();

  protected async save(): Promise<void> {
    const [entity, attribute, shown, rule] = [this.entity(), this.attribute(), this.shown(), this.rule().trim()];
    if (!entity || !attribute || (shown === 'some' && !rule)) return;
    const right = {
      entity_logicalname: entity, field_logicalname: attribute, can_read: true, can_update: shown === 'full' && this.change(),
      mask_format: shown === 'full' || shown === 'some' ? null : shown === 'hidden' ? 'full' : shown, read_condition: shown === 'some' ? rule : null,
    };
    if (await this.work.run(this.service.setFieldProfileField(this.profile(), right))) this.saved.emit();
  }
}
