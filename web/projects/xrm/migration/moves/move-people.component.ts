import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent } from '@attome/base/ui';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';

import { type ModelMapping, type PersonMapping, withPerson } from './model-mapping';
import { MoveWords } from './move-words';

/** Who the people of the other system are here: their records go to them. */
@Component({
  selector: 'xrm-move-people',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, RecordPickerComponent, TranslatePipe],
  template: `
    <p class="muted">{{ 'moves.peopleText' | translate }}</p>
    <base-data-table rowKey="source" testId="move-people" [columns]="columns()" [rows]="mapping().users" [label]="'moves.tab.people' | translate" [searchLabel]="'moves.findPerson' | translate"
                     [emptyHeading]="'moves.noPeople' | translate" [emptyText]="'moves.noPeopleText' | translate">
      <ng-template [baseCell]="mapping().users" column="target" let-row>
        <xrm-record-picker [value]="row.target" (valueChange)="changed.emit(chosen(row, $event))" [testId]="'person-' + row.source" [label]="words.say('personFor', { name: row.name })" [placeholder]="'moves.nobody' | translate" />
      </ng-template>
    </base-data-table>
  `,
  styles: ':host { display: contents; } p { margin: 0; } xrm-record-picker { max-inline-size: 22rem; }',
})
export class MovePeopleComponent {
  protected readonly words = inject(MoveWords);

  readonly mapping = input.required<ModelMapping>();
  readonly changed = output<ModelMapping>();

  protected readonly columns = computed<DataColumn<PersonMapping>[]>(() => [
    { key: 'name', label: this.words.say('personThere'), note: row => row.email },
    { key: 'target', label: this.words.say('personHere'), sortable: false },
  ]);

  protected chosen({ source }: PersonMapping, target: string | null): ModelMapping { return withPerson(this.mapping(), source, target); }
}
