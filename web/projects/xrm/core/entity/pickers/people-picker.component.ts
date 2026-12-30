import { ChangeDetectionStrategy, Component, booleanAttribute, inject, input, model } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import type { ComboOption } from '@attome/base/ui';
import { PERSON, RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { RecordPickerComponent } from './record-picker.component';

/** Several people (or records of another type), each found by name: `<xrm-people-picker [(ids)]="members" />`. */
@Component({
  selector: 'xrm-people-picker',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RecordNameComponent, RecordPickerComponent, TranslatePipe],
  template: `
    @if (ids().length) {
      <ul class="chip-list">
        @for (id of ids(); track id) {
          <li class="chip">
            <xrm-record-name [entity]="entity()" [id]="id" />
            <button type="button" class="chip-remove" [attr.aria-label]="'pickers.remove' | translate: { name: nameOf(id) }" (click)="remove(id)">
              <i class="las la-times" aria-hidden="true"></i>
            </button>
          </li>
        }
      </ul>
    }
    <xrm-record-picker adds [required]="required()" [entity]="entity()" [label]="label()" [inputId]="inputId()" [testId]="testId()" (chosen)="add($event)" />
  `,
  styles: ':host { display: grid; gap: .5rem; min-inline-size: 0; }',
})
export class PeoplePickerComponent {
  private readonly names = inject(RecordNames);
  private readonly lang = inject(LangService);

  readonly ids = model<readonly string[]>([]);
  readonly entity = input(PERSON);
  /** At least one is needed. */
  readonly required = input(false, { transform: booleanAttribute });
  readonly label = input('');
  readonly inputId = input('');
  readonly testId = input('');

  nameOf(id: string): string {
    return this.names.record(this.entity(), id) || this.lang.translate('names.record');
  }

  add(option: ComboOption | null): void {
    if (option && !this.ids().includes(option.value)) this.ids.update(ids => [...ids, option.value]);
  }

  remove(id: string): void {
    this.ids.update(ids => ids.filter(one => one !== id));
  }
}
