import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input, output, signal } from '@angular/core';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, OutcomeComponent, pageWork, RowActionsDirective } from '@attome/base/ui';
import { AdminService } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, recordRight } from '@attome/xrm/core/shipped-names';
import type { Observable } from 'rxjs';

import { NO_RIGHTS, OPERATIONS, type Operation, type Rights, RightsWords, reachOf } from './levels';
import { ReachComponent } from './reach.component';
import { type RightsChange, TypeRightsComponent } from './type-rights.component';

interface TypeRow { id: string; name: string; label: string; used: boolean }
const SHOWN = ['used', 'every'] as const;

/**
 * What a role or a permission set may do with each record type: one line a
 * type, the colour stronger the further it reaches, everything about one type
 * in a panel. The page that shows it says how a change is saved.
 */
@Component({
  selector: 'xrm-record-rights',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, OutcomeComponent, ReachComponent, RowActionsDirective, TranslatePipe, TypeRightsComponent],
  template: `
    @if (!editing()) { <base-outcome [work]="work" /> }
    <base-data-table testId="record-rights" rowKey="name" sort="label" [searchFrom]="0" [columns]="columns()" [rows]="rows()" [error]="error() ?? types.error()" (retry)="changed.emit()"
                     [label]="'rights.title' | translate" [searchLabel]="'rights.find' | translate" [emptyHeading]="'rights.none' | translate" [emptyText]="(readonly() ? '' : 'rights.noneText') | translate">
      <ng-container tableFilter>
        <ng-content select="[rightsFilter]" />
        <div class="seg" role="group" [attr.aria-label]="'rights.title' | translate">
          @for (one of choices; track one) {
            <button type="button" [attr.data-shown]="one" [attr.aria-pressed]="shown() === one" (click)="shown.set(one)">{{ words.say('shown.' + one) }}@if (one === 'used' && every()) { <span class="count">{{ count() }}</span> }</button>
          }
        </div>
      </ng-container>
      @if (!readonly()) { <button emptyAction type="button" class="btn btn-primary" (click)="shown.set('every')">{{ 'rights.add' | translate }}</button> }
      @for (operation of operations; track operation) {
        <ng-template [baseCell]="rows()" [column]="operation" let-row><xrm-reach [reach]="reach(row.name, operation)" /></ng-template>
      }
      <ng-template [baseRowActions]="rows()" let-row>
        <button type="button" class="btn btn-sm" [attr.data-change]="row.name" (click)="open(row.name)">{{ (readonly() ? 'rights.look' : 'rights.change') | translate }}</button>
      </ng-template>
    </base-data-table>
    <p class="hint">{{ 'rights.legend' | translate }}</p>
    @if (editing(); as entity) {
      <xrm-type-rights [entity]="entity" [rights]="rights() ?? none" [known]="known()" [readonly]="readonly()" [owns]="owns()" [conditions]="conditions()" [below]="below()" [busy]="work.busy()" [failed]="work.failed()"
                       (saved)="keep($event)" (conditioned)="changed.emit()" (closed)="editing.set(null)" />
    }
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class RecordRightsComponent {
  private readonly admin = inject(AdminService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(EntityNames);
  protected readonly words = inject(RightsWords);

  /** What is allowed; nothing while it is on its way. */
  readonly rights = input.required<Rights | null | undefined>();
  /** The permissions there are, by code. */
  readonly known = input.required<ReadonlySet<string>>();
  readonly error = input<string | null>(null);
  readonly readonly = input(false, { transform: booleanAttribute });
  readonly owns = input(false, { transform: booleanAttribute });
  readonly conditions = input(false, { transform: booleanAttribute });
  readonly below = input(false, { transform: booleanAttribute });
  /** Saves what was changed about one record type; nothing where it can only be looked at. */
  readonly save = input<((change: RightsChange) => Observable<unknown>) | null>(null);
  /** What is allowed has moved, so it must be read again. */
  readonly changed = output();

  protected readonly none = NO_RIGHTS;
  protected readonly work = pageWork(() => this.changed.emit());
  protected readonly operations = OPERATIONS;
  protected readonly choices = SHOWN;
  protected readonly types = answerTo(() => 1, () => this.admin.listEntities());
  /** Every record type there are permissions for. */
  protected readonly every = computed<TypeRow[] | null>(() => {
    const [types, rights, known] = [this.types.value(), this.rights(), this.known()];
    if (!types || !rights || !known.size) return null;
    const used = new Set([...rights.granted.keys()].map(code => recordRight(code)?.type));
    return types.filter(type => known.has(`${type.logicalname}.read`)).map(type => ({ id: type.id, name: type.logicalname, label: type.name, used: used.has(type.logicalname) }));
  });
  protected readonly count = computed(() => this.format.number(this.every()?.filter(type => type.used).length ?? 0));
  protected readonly shown = signal<(typeof SHOWN)[number]>('used');
  protected readonly rows = computed(() => {
    const [every, shown] = [this.every(), this.shown()];
    return shown === 'used' ? every?.filter(type => type.used) : every;
  });
  protected readonly editing = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<TypeRow>[]>(() => [
    { key: 'label', label: this.words.say('type'), note: type => type.name },
    ...OPERATIONS.map((operation): DataColumn<TypeRow> => ({
      key: operation, label: this.words.say(`operation.${operation}`), wideOnly: operation === 'hand' || operation === 'share' || operation === 'many',
      value: type => { const { level, like } = this.reach(type.name, operation); return level === null ? -1 : like ? level - .5 : level; },
    })),
  ]);

  protected reach(type: string, operation: Operation) { return reachOf(this.rights() ?? this.none, type, operation); }
  protected open(type: string): void {
    this.work.clear();
    this.editing.set(type);
  }

  protected async keep(change: RightsChange): Promise<void> {
    const save = this.save();
    if (save && await this.work.run(save(change), this.words.say('saved', { type: this.names.label(change.entity) }))) this.editing.set(null);
  }
}
