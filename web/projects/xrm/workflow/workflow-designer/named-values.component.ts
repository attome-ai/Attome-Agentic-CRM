import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { humanise } from '@attome/xrm/core/admin/data';

import { TypedValueComponent, type ValueKind } from './typed-value.component';

/** A value that is asked for by its name. */
export interface NamedValue { readonly name: string; readonly label: string; readonly kind: ValueKind | null; readonly required?: boolean; readonly note?: string }

/**
 * Values by their names: those that are known to be asked for, each with its
 * words, and any others somebody adds.
 */
@Component({
  selector: 'xrm-named-values',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe, TypedValueComponent],
  template: `
    @for (one of asked(); track one.name) {
      <div class="field" [attr.data-value]="one.name"><label [attr.for]="inputId() + one.name">{{ one.label }}@if (one.required) { <span class="xf-required"></span> }</label>
        <xrm-typed-value [as]="one.kind" [inputId]="inputId() + one.name" [value]="values()[one.name]" (changed)="put(one.name, $event)" />
        @if (one.note) { <span class="hint" dir="auto">{{ one.note }}</span> }
      </div>
    }
    @for (name of others(); track name) {
      <div class="other" [attr.data-value]="name">
        <span class="hint" dir="auto">{{ humanise(name) }}</span>
        <xrm-typed-value [label]="humanise(name)" [value]="values()[name]" (changed)="put(name, $event ?? '')" />
        <button type="button" class="icon-btn icon-btn-small" data-part="remove" [attr.aria-label]="'pickers.remove' | translate: { name: humanise(name) }" (click)="put(name, undefined)"><i class="las la-times" aria-hidden="true"></i></button>
      </div>
    }
    @if (!asked().length || others().length) {
      <div class="add">
        <input type="text" dir="auto" autocomplete="off" data-part="name" [id]="inputId()" [placeholder]="'flowDesigner.values.name' | translate" [attr.aria-label]="'flowDesigner.values.name' | translate"
               [value]="name()" (input)="name.set($any($event.target).value)" (keydown.enter)="$event.preventDefault(); add()" />
        <button type="button" class="btn" data-part="add" [disabled]="!fresh()" (click)="add()"><i class="las la-plus" aria-hidden="true"></i>{{ 'flowDesigner.values.add' | translate }}</button>
      </div>
    }
  `,
  styles: `
    :host { display: grid; gap: .75rem; min-inline-size: 0; }
    .other { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: .25rem .5rem; }
    .other > .hint { grid-column: 1 / -1; }
    .add { display: flex; gap: .5rem; }
    .add > input { flex: 1; min-inline-size: 0; }
  `,
})
export class NamedValuesComponent {
  readonly values = input.required<Readonly<Record<string, unknown>>>();
  readonly asked = input<readonly NamedValue[]>([]);
  readonly inputId = input('');
  /** All values after a change; undefined when none is left. */
  readonly changed = output<Record<string, unknown> | undefined>();

  protected readonly humanise = humanise;
  protected readonly others = computed(() => Object.keys(this.values()).filter(name => !this.asked().some(one => one.name === name)));
  protected readonly name = signal('');
  protected readonly fresh = computed(() => { const name = this.name().trim(); return name && !(name in this.values()) ? name : ''; });

  protected put(name: string, value: unknown): void {
    const { [name]: _, ...rest } = this.values();
    // A changed value keeps its place among the others.
    const next = value === undefined ? rest : { ...this.values(), [name]: value };
    this.changed.emit(Object.keys(next).length ? next : undefined);
  }

  protected add(): void {
    if (!this.fresh()) return;
    this.put(this.fresh(), '');
    this.name.set('');
  }
}
