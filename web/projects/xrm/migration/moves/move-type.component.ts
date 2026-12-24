import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { CellDirective, ComboComponent, type ComboOption, type DataColumn, DataTableComponent, RowActionsDirective } from '@attome/base/ui';
import type { FieldSchema } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { map } from 'rxjs';

import { takesCells } from '../files/import-fields';
import {
  type FieldMapping, type MapAction, type MappingProblem, type SourceType, type TypeMapping, asNew, choicesOf, fitsAsName, into, matched, newName, shared, withField,
} from './model-mapping';
import { MoveFieldComponent } from './move-field.component';
import { MoveWords } from './move-words';

const ACTIONS = ['map', 'create', 'skip'] as const;
/** The choice "a new field" beside the fields that are here; no field is called that. */
const NEW = '+';

/** One record type of the other system: where its records go, and which field each of its fields fills. */
@Component({
  selector: 'xrm-move-type',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, ComboComponent, DataTableComponent, MoveFieldComponent, RowActionsDirective, TranslatePipe, TypePickerComponent],
  template: `
    <section class="card field-stack" data-testid="move-type">
      <div class="section-header">
        <h2 dir="auto">{{ type().source_label }}</h2>
        <div class="seg" role="group" [attr.aria-label]="'moves.whatBecomes' | translate">
          @for (one of actions; track one) { <button type="button" [attr.data-action]="one" [attr.aria-pressed]="type().action === one" (click)="act(one)">{{ words.say('action.' + one) }}</button> }
        </div>
      </div>
      @switch (type().action) {
        @case ('map') {
          <div class="field"><label for="move-target">{{ 'moves.typeHere' | translate }}</label>
            <xrm-type-picker required inputId="move-target" testId="move-target" [value]="type().target" (valueChange)="goInto($event)" /></div>
        }
        @case ('create') {
          <label class="field"><span>{{ 'moves.apiName' | translate }}</span>
            <input required dir="ltr" maxlength="48" autocomplete="off" spellcheck="false" data-type-name [value]="type().target" [attr.aria-invalid]="nameFits() ? null : true" (change)="rename($any($event.target).value)" />
            @if (nameFits()) { <span class="hint">{{ 'moves.newTypeHint' | translate: { name: type().source_label } }}</span> } @else { <span class="field-error">{{ 'moves.nameRule' | translate }}</span> }</label>
        }
        @default { <p class="muted">{{ 'moves.leftOutText' | translate }}</p> }
      }
      @for (text of ownProblems(); track text) { <p class="field-error" role="alert" data-problem>{{ text }}</p> }
    </section>

    @if (type().action !== 'skip') {
      <base-data-table rowKey="source" testId="move-fields" [columns]="columns()" [rows]="rows()" [error]="here.error()" (retry)="turn.set(turn() + 1)" [label]="words.say('fieldsOf', { type: type().source_label })" [searchLabel]="'moves.findField' | translate">
        <ng-template [baseCell]="rows()" column="here" let-row>
          @if (type().action === 'map') {
            <base-combo [options]="options()" [value]="row.action === 'skip' ? null : row.action === 'create' ? newField : row.target" (valueChange)="send(row, $event)" [testId]="'here-' + row.source"
                        [text]="row.target" [label]="words.say('hereFor', { field: row.source_label })" [placeholder]="'moves.leftOut' | translate" />
          } @else {
            <label class="checkbox-row"><input type="checkbox" [attr.data-bring]="row.source" [checked]="row.action !== 'skip'" (change)="send(row, row.action === 'skip' ? newField : null)" /><span>{{ 'moves.bring' | translate }}</span></label>
          }
          @for (note of notes(row); track note.text) { <span [class]="note.bad ? 'field-error' : 'cell-muted'" dir="auto">{{ note.text }}</span> }
        </ng-template>
        <ng-template [baseRowActions]="rows()" let-row>
          @if (row.action === 'create' || (row.action === 'map' && row.choices.length)) {
            <button type="button" class="icon-btn icon-btn-small" [attr.data-details]="row.source" [attr.aria-label]="words.say('details', { field: row.source_label })" (click)="open.set(row.source)"><i class="las la-pen" aria-hidden="true"></i></button>
          }
        </ng-template>
      </base-data-table>
    }
    @if (opened(); as field) { <xrm-move-field [field]="field" [type]="type().target" [choices]="choicesFor(field)" (saved)="change(field, $event)" (closed)="open.set(null)" /> }
  `,
  styles: ':host { display: contents; } base-combo { max-inline-size: 22rem; } h2 { margin: 0; }',
})
export class MoveTypeComponent {
  private readonly entities = inject(EntityService);
  protected readonly words = inject(MoveWords);

  readonly type = input.required<TypeMapping>();
  /** The same type as the other system describes it. */
  readonly there = input<SourceType>();
  /** What the server found wrong with it, or with a field of it, when it was last saved. */
  readonly problems = input<readonly MappingProblem[]>([]);
  readonly changed = output<TypeMapping>();

  protected readonly actions = ACTIONS;
  protected readonly newField = NEW;
  protected readonly turn = signal(0);
  protected readonly here = answerTo(
    () => { const { action, target } = this.type(); return action === 'map' && target ? { target, turn: this.turn() } : null; },
    ({ target }) => this.entities.getSchema(target).pipe(map(({ fields }) => ({ target, fields }))),
  );
  /** The fields of the type the records go into; none while they are on their way, never those of the type before it. */
  private readonly known = computed(() => { const here = this.here.value(); return here?.target === this.type().target ? here.fields : null; });
  private readonly fields = computed(() => (this.known() ?? []).filter(takesCells));
  protected readonly rows = computed(() => (this.type().action === 'map' && !this.known() ? undefined : this.type().attributes));
  private readonly merged = computed(() => shared(this.type()));

  protected readonly options = computed<ComboOption[]>(() => {
    const { words } = this;
    const fields = this.fields().map(field => ({ value: field.name, label: field.display_name || field.name, note: words.kind(field.field_type) }));
    return [{ value: NEW, label: words.say('newField'), note: words.say('newFieldNote') }, ...fields.sort((a, b) => a.label.localeCompare(b.label))];
  });
  protected readonly columns = computed<DataColumn<FieldMapping>[]>(() => {
    const { words } = this;
    return [
      { key: 'source_label', label: words.say('fieldThere'), sortable: false, note: row => words.kind(this.kindOf(row)) },
      { key: 'here', label: words.say('fieldHere'), sortable: false },
    ];
  });
  protected readonly ownProblems = computed(() => this.problems().filter(one => !one.field).map(one => this.words.problem(one)));
  protected readonly nameFits = computed(() => fitsAsName(this.type().target));

  /** The field whose details are open. */
  protected readonly open = signal<string | null>(null);
  protected readonly opened = computed(() => this.type().attributes.find(field => field.source === this.open()) ?? null);

  protected act(action: MapAction): void {
    const type = this.type();
    if (type.action === action) return;
    if (action !== 'create') { this.changed.emit({ ...type, action }); return; }
    // Nothing is there yet that a field could go into.
    const fresh: TypeMapping = { ...type, action, target: fitsAsName(type.target) && type.action === 'skip' ? type.target : newName(type.source) };
    this.changed.emit({ ...fresh, attributes: matched(fresh, [], this.there()) });
  }

  /** Sends the records to another type here; its fields are matched by name anew. */
  protected goInto(target: string | null): void {
    if (!target || target === this.type().target) return;
    const type = { ...this.type(), target };
    this.entities.getSchema(target).subscribe({
      next: ({ fields }) => this.changed.emit({ ...type, attributes: matched(type, fields.filter(takesCells), this.there()) }),
      error: () => this.changed.emit(type),
    });
  }

  protected rename(target: string): void { this.changed.emit({ ...this.type(), target: target.trim() }); }

  protected send(row: FieldMapping, name: string | null): void {
    const from = this.there()?.fields.find(field => field.name === row.source);
    const field = this.fields().find(one => one.name === name);
    this.change(row, !name ? { action: 'skip' } : field ? into(row, field, from) : asNew(row, from));
  }

  protected change(row: FieldMapping, change: Partial<FieldMapping>): void {
    this.open.set(null);
    this.changed.emit(withField(this.type(), row.source, change));
  }

  protected choicesFor({ target }: FieldMapping): readonly string[] { return choicesOf(this.schemaOf(target)); }

  /** What to know about a field: what is wrong, what is added, what goes together. */
  protected notes(row: FieldMapping): { text: string; bad?: boolean }[] {
    const { words } = this;
    if (row.action === 'skip') return [];
    const wrong = this.problems().filter(one => one.field === row.source).map(one => ({ text: words.problem(one), bad: true }));
    if (row.action === 'create') return [...wrong, { text: words.say('asNewField', { name: row.source_label, kind: words.kind(row.field_type) }) }];
    const together = this.merged().get(row.target)?.filter(name => name !== row.source_label) ?? [];
    const added = row.choices.filter(choice => !choice.target).length;
    return [
      ...wrong,
      ...(row.type_mismatch ? [{ text: words.say('mismatch', { from: words.kind(this.kindOf(row)), into: words.kind(row.field_type) }), bad: true }] : []),
      ...(together.length ? [{ text: words.together(together) }] : []),
      ...(added ? [{ text: words.count('choicesAdded', added) }] : []),
    ];
  }

  private kindOf(row: FieldMapping): string { return this.there()?.fields.find(field => field.name === row.source)?.attome_type ?? row.field_type; }
  private schemaOf(name: string): FieldSchema | undefined { return this.fields().find(field => field.name === name); }
}
