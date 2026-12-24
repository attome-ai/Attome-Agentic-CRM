import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, ModalComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';

import { MoveWords } from './move-words';
import { type LoadedType, MovesService } from './moves.service';

/** A record that does not hold what was sent for it. */
interface Differing { id: string; entity: string; fields: string }

/** What a load brought into each record type, beside what the other system sent. */
@Component({
  selector: 'xrm-load-compare',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, ModalComponent, RecordNameComponent, RouterLink, TranslatePipe],
  template: `
    <base-modal wide testId="load-compare" [open]="true" [heading]="'moves.compare' | translate" [lead]="'moves.compareLead' | translate" (closed)="closed.emit()">
      <div class="page-stack">
        <base-data-table rowKey="entity" testId="loaded-types" [columns]="columns()" [rows]="found.value()?.entities" [error]="found.error()" (retry)="turn.set(turn() + 1)"
                         [label]="'moves.compare' | translate" [emptyHeading]="'moves.nothingSent' | translate">
          <ng-template [baseCell]="found.value()?.entities" column="invalid" let-row>
            <span class="cell-body">
              @for (part of row.refused_in; track part.id) {
                <a class="cell-link" routerLink="/xrm/admin/migration" [queryParams]="{ type: row.entity, id: part.id }" [attr.data-refused]="part.id">{{ words.count('rows', part.invalid) }}</a>
              } @empty { <span>{{ format.number(row.invalid) }}</span> }
            </span>
          </ng-template>
        </base-data-table>
        @if (differing().length) {
          <h3>{{ 'moves.differing' | translate }}</h3>
          <p class="muted">{{ 'moves.differingText' | translate }}</p>
          <base-data-table rowKey="id" testId="differing" [columns]="differences" [rows]="differing()" [label]="'moves.differing' | translate">
            <ng-template [baseCell]="differing()" column="id" let-row><xrm-record-name [entity]="row.entity" [id]="row.id" link /></ng-template>
          </base-data-table>
        }
      </div>
      <button modalActions type="button" class="btn" (click)="closed.emit()">{{ 'ui.close' | translate }}</button>
    </base-modal>
  `,
  styles: 'h3, p { margin: 0; }',
})
export class LoadCompareComponent {
  private readonly service = inject(MovesService);
  protected readonly format = inject(LocalFormat);
  protected readonly words = inject(MoveWords);

  readonly move = input.required<string>();
  readonly load = input.required<string>();
  readonly closed = output();

  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ move: this.move(), load: this.load(), turn: this.turn() }), ({ move, load }) => this.service.compare(move, load));
  protected readonly differing = computed<Differing[]>(() => (this.found.value()?.entities ?? []).flatMap(({ entity, samples }) =>
    samples.filter(one => one.mismatched.length).map(one => ({ id: one.record_id, entity, fields: this.format.list(one.mismatched.map(name => this.words.field(entity, name))) }))));

  protected readonly columns = computed<DataColumn<LoadedType>[]>(() => {
    const { words } = this;
    const number = (key: 'sent' | 'created' | 'updated' | 'live'): DataColumn<LoadedType> => ({ key, label: words.say(`loaded.${key}`), kind: 'number' });
    return [
      { key: 'entity', label: words.say('typeHere'), value: row => words.type(row.entity), link: row => `/xrm/entity/${row.entity}/list`, note: row => (row.unfinished ? words.say('status.writing') : null) },
      number('sent'), number('created'), number('updated'), { key: 'invalid', label: words.say('loaded.refused'), kind: 'number' }, number('live'),
    ];
  });
  protected readonly differences: DataColumn<Differing>[] = [
    { key: 'id', label: this.words.say('record'), sortable: false }, { key: 'entity', label: this.words.say('typeHere'), value: row => this.words.type(row.entity) },
    { key: 'fields', label: this.words.say('fieldHere'), sortable: false },
  ];
}
