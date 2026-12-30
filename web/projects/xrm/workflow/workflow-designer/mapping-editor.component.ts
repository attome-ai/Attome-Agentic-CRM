import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ComboComponent, type ComboOption } from '@attome/base/ui';

import { nameOfPointer, pointerOfName } from '../flow-data';
import { TypedValueComponent } from './typed-value.component';

/** One name in the new data, and where its value is from: a name in what comes in (none of them: all of it), or always the same. */
interface MappingRow { readonly to: string; readonly from: string | null; readonly value?: unknown; readonly otherwise?: unknown }

/** A mapping as `attome_workflow::map` reads it, row by row, and back. Pure. */
export function mappingRows(mapping: unknown): MappingRow[] {
  return Object.entries((mapping && typeof mapping === 'object' && !Array.isArray(mapping) ? mapping : {}) as Record<string, unknown>).map(([to, source]) => {
    if (typeof source === 'string') return { to, from: nameOfPointer(source) };
    const { from, value, default: otherwise } = (source ?? {}) as { from?: unknown; value?: unknown; default?: unknown };
    return typeof from === 'string' ? { to, from: nameOfPointer(from), otherwise } : { to, from: null, value };
  });
}

export function mappingOf(rows: readonly MappingRow[]): Record<string, unknown> | undefined {
  if (!rows.length) return undefined;
  return Object.fromEntries(rows.map(({ to, from, value, otherwise }) => [
    to, from === null ? { value: value ?? null } : otherwise === undefined ? pointerOfName(from) : { from: pointerOfName(from), default: otherwise },
  ]));
}

/** What a step puts together out of what comes in: each new name and where its value is from. */
@Component({
  selector: 'xrm-mapping-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, TranslatePipe, TypedValueComponent],
  template: `
    @for (row of rows(); track $index; let i = $index) {
      <div class="row" role="group" [attr.aria-label]="labelOf(row.to)" [attr.data-row]="row.to">
        <div class="head"><strong dir="auto">{{ labelOf(row.to) }}</strong>
          <button type="button" class="icon-btn icon-btn-small" data-part="remove" [attr.aria-label]="'pickers.remove' | translate: { name: labelOf(row.to) }" (click)="remove(i)"><i class="las la-times" aria-hidden="true"></i></button>
        </div>
        <select data-part="kind" [attr.aria-label]="'flowDesigner.mapping.where' | translate" (change)="become(i, $any($event.target).value)">
          <option value="from" [selected]="!!row.from">{{ 'flowDesigner.mapping.from' | translate }}</option>
          <option value="all" [selected]="row.from === ''">{{ 'flowDesigner.mapping.all' | translate }}</option>
          <option value="value" [selected]="row.from === null">{{ 'flowDesigner.mapping.always' | translate }}</option>
        </select>
        @if (row.from === null) { <xrm-typed-value [label]="'flowDesigner.value.label' | translate" [value]="row.value" (changed)="put(i, { value: $event })" /> }
        @else if (row.from) {
          <base-combo free required [options]="names()" [value]="row.from" [text]="row.from" [label]="'flowDesigner.mapping.name' | translate" [placeholder]="'flowDesigner.mapping.name' | translate" (valueChange)="put(i, { from: $event ?? '' })" />
          @if (row.otherwise !== undefined || opened().includes(row.to)) {
            <span class="hint">{{ 'flowDesigner.mapping.otherwise' | translate }}</span>
            <xrm-typed-value [label]="'flowDesigner.mapping.otherwise' | translate" [value]="row.otherwise" (changed)="put(i, { otherwise: $event })" />
          } @else { <button type="button" class="btn-text" data-part="otherwise" (click)="opened.set([...opened(), row.to])">{{ 'flowDesigner.mapping.addOtherwise' | translate }}</button> }
        }
      </div>
    }
    <base-combo free adds [options]="offered()" [inputId]="inputId()" testId="mapping-add" [label]="'flowDesigner.mapping.add' | translate" [placeholder]="'flowDesigner.mapping.add' | translate" (chosen)="add($event)" />
  `,
  styles: `
    :host { display: grid; gap: .75rem; min-inline-size: 0; }
    .row { display: grid; gap: .5rem; padding: .625rem; border: 1px solid var(--color-border); border-radius: var(--radius); }
    .head { display: flex; align-items: center; justify-content: space-between; gap: .5rem; min-inline-size: 0; overflow-wrap: anywhere; }
    .btn-text { justify-self: start; }
  `,
})
export class MappingEditorComponent {
  readonly mapping = input<unknown>();
  /** The names known to come in. */
  readonly names = input<readonly ComboOption[]>([]);
  /** The names it is made for: the fields of the record type the next step writes. */
  readonly targets = input<readonly ComboOption[]>([]);
  readonly inputId = input('');
  readonly changed = output<Record<string, unknown> | undefined>();

  protected readonly rows = computed(() => mappingRows(this.mapping()));
  /** The names for which something else is to be taken when nothing comes in. */
  protected readonly opened = signal<readonly string[]>([]);
  protected readonly offered = computed(() => this.targets().filter(({ value }) => !this.rows().some(row => row.to === value)));

  protected labelOf(name: string): string { return this.targets().find(({ value }) => value === name)?.label ?? name; }

  protected put(at: number, change: Partial<MappingRow>): void { this.emit(this.rows().map((row, i) => (i === at ? { ...row, ...change } : row))); }
  protected become(at: number, kind: string): void {
    const { to } = this.rows()[at];
    this.put(at, kind === 'value' ? { from: null, value: '', otherwise: undefined } : { from: kind === 'all' ? '' : this.likely(to), value: undefined, otherwise: undefined });
  }
  protected remove(at: number): void { this.emit(this.rows().filter((_, i) => i !== at)); }

  protected add(option: ComboOption | null): void {
    // Two dots side by side would name nothing.
    const to = (option?.value ?? '').trim().split('.').filter(Boolean).join('.');
    if (!to || this.rows().some(row => row.to === to)) return;
    this.emit([...this.rows(), { to, from: this.likely(to) }]);
  }

  /** What comes in under the same name is most likely meant, wherever it stands: `city` in `record.city`. */
  private likely(to: string): string {
    const last = to.split('.').at(-1);
    return (this.names().find(({ value }) => value === to) ?? this.names().find(({ value }) => value.split('.').at(-1) === last))?.value ?? to;
  }

  private emit(rows: readonly MappingRow[]): void { this.changed.emit(mappingOf(rows)); }
}
