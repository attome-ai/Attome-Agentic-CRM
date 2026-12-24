import { ChangeDetectionStrategy, Component, computed, input, output, viewChild } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import type { EntitySchema, FieldSchema } from '@attome/xrm';
import { FieldPickerComponent } from '@attome/xrm/core/entity/pickers';

import type { FieldRight } from './portals.service';
import { isFile, isShowable, isWritable } from './right-draft';

/** The fields of a record type that a portal's role gets to see, one by one: what is not listed stays hidden. */
@Component({
  selector: 'xrm-portal-right-fields',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FieldPickerComponent, TranslatePipe],
  host: { class: 'field-stack' },
  template: `
    @if (rows().length) {
      <div class="table-wrap"><table>
        <thead><tr>
          <th scope="col">{{ 'portalAdmin.right.field' | translate }}</th><th scope="col">{{ 'portalAdmin.right.shown' | translate }}</th>
          @if (writes()) { <th scope="col">{{ 'portalAdmin.right.filled' | translate }}</th> }
          <th scope="col">{{ 'portalAdmin.right.searched' | translate }}</th><th scope="col"><span class="visually-hidden">{{ 'portalAdmin.remove' | translate }}</span></th>
        </tr></thead>
        <tbody>
          @for (row of rows(); track row.right.field) {
            <tr [attr.data-field]="row.right.field">
              <th scope="row"><span dir="auto">{{ row.name }}</span>
                @if (row.secret) {
                  <label class="checkbox-row"><input type="checkbox" required data-secret [checked]="!!row.right.allow_sensitive" (change)="set(row.right, { allow_sensitive: $any($event.target).checked })" />{{ 'portalAdmin.right.secret' | translate }}</label>
                }</th>
              <td><input type="checkbox" data-shown [checked]="row.right.can_read" [attr.aria-label]="('portalAdmin.right.shown' | translate) + ': ' + row.name" (change)="set(row.right, { can_read: $any($event.target).checked })" /></td>
              @if (writes()) {
                <td>@if (row.writable) { <input type="checkbox" data-filled [checked]="row.right.can_write" [attr.aria-label]="('portalAdmin.right.filled' | translate) + ': ' + row.name" (change)="set(row.right, { can_write: $any($event.target).checked })" /> } @else { <span class="muted">—</span> }</td>
              }
              <td>@if (row.searchable) { <input type="checkbox" data-searched [disabled]="!row.right.can_read" [checked]="row.right.can_filter && row.right.can_read" [attr.aria-label]="('portalAdmin.right.searched' | translate) + ': ' + row.name" (change)="set(row.right, { can_filter: $any($event.target).checked })" /> } @else { <span class="muted">—</span> }</td>
              <td><button type="button" class="icon-btn icon-btn-small" data-drop-field [attr.aria-label]="'portalAdmin.right.dropField' | translate: { name: row.name }" (click)="drop(row.right.field)"><i class="las la-times" aria-hidden="true"></i></button></td>
            </tr>
          }
        </tbody>
      </table></div>
    }
    <div class="field"><label for="right-field">{{ 'portalAdmin.right.addField' | translate }}</label>
      <xrm-field-picker [entity]="schemaOf()" [except]="hidden()" inputId="right-field" testId="right-field" (chosen)="add($event?.value)" /></div>
  `,
  styles: 'td, thead th:not(:first-child) { text-align: center; } .checkbox-row { font-weight: 400; margin-block-start: .25rem; white-space: normal; }',
})
export class PortalRightFieldsComponent {
  readonly type = input.required<string>();
  readonly schema = input.required<EntitySchema>();
  readonly fields = input.required<readonly FieldRight[]>();
  /** Whether the role adds or changes records, so that filling in means something. */
  readonly writes = input.required<boolean>();
  readonly changed = output<FieldRight[]>();

  private readonly picker = viewChild(FieldPickerComponent);
  protected readonly schemaOf = computed(() => this.type());
  private readonly known = computed(() => new Map(this.schema().fields.map(field => [field.name, field])));
  /** What cannot be added: what is there, and what no portal may show. */
  protected readonly hidden = computed(() => [...this.fields().map(one => one.field), ...this.schema().fields.filter(field => !isShowable(field)).map(field => field.name)]);
  protected readonly rows = computed(() => this.fields().map(right => {
    const field: FieldSchema | undefined = this.known().get(right.field);
    return { right, name: field?.display_name || right.field, secret: !!field?.is_sensitive, writable: !field || isWritable(field), searchable: !field || !isFile(field) };
  }));

  protected set(right: FieldRight, change: Partial<FieldRight>): void { this.changed.emit(this.fields().map(one => (one === right ? { ...one, ...change } : one))); }
  protected drop(field: string): void { this.changed.emit(this.fields().filter(one => one.field !== field)); }
  protected add(field: string | undefined): void {
    if (!field) return;
    this.changed.emit([...this.fields(), { field, can_read: true, can_write: false, can_filter: false, allow_sensitive: false }]);
    // The box is emptied for the next one once it has shown this choice.
    queueMicrotask(() => this.picker()?.value.set(null));
  }
}
