import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { blank, valueName, wordChoices, type SettingShape } from '@attome/xrm/core/admin/data';
import { LangService, TranslatePipe } from '@attome/base';

export interface NamedValue { value: string; label: string }

/**
 * One value of a structured setting as ordinary controls: a list as rows, a
 * map as named rows, an object as its fields. Draws itself again for each part.
 */
@Component({
  selector: 'xrm-setting-value',
  standalone: true,
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host { display: block; min-inline-size: 0; }
    .rows, .parts { display: flex; flex-direction: column; gap: .5rem; }
    .parts.beside { flex-flow: row wrap; }
    .parts > .field { flex: 1 1 9rem; }
    .row { display: flex; gap: .5rem; align-items: flex-start; }
    .row > xrm-setting-value { flex: 1 1 0; }
    .row.boxed { padding: .75rem; border: 1px solid var(--color-border); border-radius: var(--radius); }
    .checks { display: flex; flex-wrap: wrap; gap: .5rem 1rem; }
    .rows > button { align-self: flex-start; }
    input:not([type='checkbox']), select { inline-size: 100%; }
  `,
  template: `
    @let s = shape();
    @switch (s.is) {
      @case ('switch') {
        <input type="checkbox" role="switch" [checked]="value() === true" [attr.aria-label]="label()" (change)="changed.emit($any($event.target).checked)" />
      }
      @case ('number') {
        <input type="number" step="any" [value]="value() ?? ''" [attr.aria-label]="label()" (change)="number($any($event.target).value)" />
      }
      @case ('time') {
        <input type="time" [value]="value() ?? ''" [attr.aria-label]="label()" (change)="changed.emit($any($event.target).value)" />
      }
      @case ('choice') {
        <select [attr.aria-label]="label()" (change)="changed.emit($any($event.target).value)">
          <option value="" [selected]="!value()">{{ 'systemSettings.choose' | translate }}</option>
          @for (o of choices(); track o.value) {
            <option [value]="o.value" [selected]="o.value === value()">{{ o.label }}</option>
          }
        </select>
      }
      @case ('group') {
        <div class="parts" [class.beside]="s.fields.length < 6">
          @for (f of s.fields; track f.key) {
            <div class="field">
              <span>{{ nameOf(f.key) }}</span>
              <xrm-setting-value [shape]="f.shape" [value]="part(f.key)" [label]="nameOf(f.key)" [entities]="entities()"
                                 (changed)="setField(f.key, $event)" />
            </div>
          }
        </div>
      }
      @case ('list') {
        @if (checks(); as options) {
          <div class="checks">
            @for (o of options; track o.value) {
              <label class="checkbox-row"><input type="checkbox" [checked]="rows().includes(o.value)" (change)="toggle(o.value)" /><span>{{ o.label }}</span></label>
            }
          </div>
        } @else {
          <div class="rows">
            @for (row of rows(); track $index) {
              <div class="row" [class.boxed]="s.item.is === 'group'">
                <xrm-setting-value [shape]="s.item" [value]="row" [label]="label()" [entities]="entities()" (changed)="setRow($index, $event)" />
                <button type="button" class="icon-btn" [attr.aria-label]="'systemSettings.remove' | translate" (click)="removeRow($index)"><i class="las la-times" aria-hidden="true"></i></button>
              </div>
            } @empty { <p class="muted">{{ 'systemSettings.nothingSet' | translate }}</p> }
            <button type="button" class="btn btn-sm" data-testid="value-add" (click)="addRow(s.item)"><i class="las la-plus" aria-hidden="true"></i>{{ 'systemSettings.add' | translate }}</button>
          </div>
        }
      }
      @case ('map') {
        <div class="rows">
          @for (row of pairs(); track $index) {
            <div class="row boxed">
              @if (row[0] === '*') {
                <strong>{{ 'systemSettings.everyOther' | translate }}</strong>
              } @else {
                <xrm-setting-value [shape]="s.key" [value]="row[0]" [label]="label()" [entities]="entities()" (changed)="setRow($index, [$event, row[1]])" />
              }
              <xrm-setting-value [shape]="s.value" [value]="row[1]" [label]="label()" [entities]="entities()" (changed)="setRow($index, [row[0], $event])" />
              <button type="button" class="icon-btn" [attr.aria-label]="'systemSettings.remove' | translate" (click)="removeRow($index)"><i class="las la-times" aria-hidden="true"></i></button>
            </div>
          } @empty { <p class="muted">{{ 'systemSettings.nothingSet' | translate }}</p> }
          <button type="button" class="btn btn-sm" data-testid="value-add" (click)="addPair(s.value)"><i class="las la-plus" aria-hidden="true"></i>{{ 'systemSettings.add' | translate }}</button>
        </div>
      }
      @default {
        <input type="text" dir="auto" [value]="value() ?? ''" [attr.aria-label]="label()" (change)="changed.emit($any($event.target).value)" />
      }
    }
  `,
})
export class SettingValueComponent {
  private readonly lang = inject(LangService);

  readonly shape = input.required<SettingShape>();
  readonly value = input<unknown>();
  readonly label = input('');
  /** The record types a value may name. */
  readonly entities = input<NamedValue[]>([]);
  readonly changed = output<unknown>();

  readonly rows = computed(() => (this.value() ?? []) as unknown[]);
  readonly pairs = computed(() => (this.value() ?? []) as [string, unknown][]);

  /** The named choices; a value outside them stays, so saving never drops it. */
  readonly choices = computed<{ value: string | number; label: string }[]>(() => {
    const shape = this.shape();
    if (shape.is !== 'choice') return [];
    const lang = this.lang.current();
    const all = shape.of === 'entity' ? this.entities()
      : shape.of ? wordChoices(shape.of, lang)
      : (shape.options ?? []).map(value => ({ value, label: valueName(value, lang) }));
    const value = this.value();
    return typeof value === 'string' && value && !all.some(o => o.value === value)
      ? [...all, { value, label: valueName(value, lang) }] : all;
  });

  /** A list of a few fixed choices is a row of tick boxes. */
  readonly checks = computed<{ value: string | number; label: string }[] | null>(() => {
    const shape = this.shape();
    if (shape.is !== 'list' || shape.item.is !== 'choice' || !shape.item.options) return null;
    return shape.item.options.map(value => ({ value, label: valueName(value, this.lang.current()) }));
  });

  nameOf(key: string): string {
    return valueName(key, this.lang.current());
  }

  part(key: string): unknown {
    return (this.value() as Record<string, unknown> | null)?.[key];
  }

  number(text: string): void {
    this.changed.emit(text === '' ? null : Number(text));
  }

  setField(key: string, value: unknown): void {
    this.changed.emit({ ...(this.value() as object | null), [key]: value });
  }

  setRow(index: number, value: unknown): void {
    this.changed.emit(this.rows().map((row, i) => (i === index ? value : row)));
  }

  removeRow(index: number): void {
    this.changed.emit(this.rows().filter((_, i) => i !== index));
  }

  addRow(item: SettingShape): void {
    this.changed.emit([...this.rows(), blank(item)]);
  }

  addPair(value: SettingShape): void {
    this.changed.emit([...this.rows(), ['', blank(value)]]);
  }

  toggle(value: string | number): void {
    const rows = this.rows();
    this.changed.emit(rows.includes(value) ? rows.filter(v => v !== value) : [...rows, value]);
  }
}
