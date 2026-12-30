import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, output } from '@angular/core';
import { TranslatePipe } from '@attome/base';

const UNITS = { millisecond: 1, second: 1000, minute: 60_000, hour: 3_600_000, day: 86_400_000 } as const;
export type SpanUnit = keyof typeof UNITS;
const ALL = Object.keys(UNITS) as SpanUnit[];

/** A length of time in milliseconds. Pure. */
export const lengthOf = (value: number, of: SpanUnit): number => value * UNITS[of];

/** The largest unit that says a length of time in a whole number. Pure. */
export function unitOf(value: number, of: SpanUnit): SpanUnit {
  const length = lengthOf(value, of);
  return (length && ALL.slice(ALL.indexOf(of)).filter(unit => length % UNITS[unit] === 0).at(-1)) || of;
}

/** A length of time as people say it, "3 days", kept as a number of one unit (`of`). */
@Component({
  selector: 'xrm-span-input',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    <input type="number" min="0" step="any" data-part="number" [id]="inputId()" [value]="number() ?? ''" [placeholder]="usual() ?? ''" (input)="put($any($event.target).value)" />
    <select data-part="unit" [attr.aria-label]="'flowDesigner.unit.label' | translate" (change)="count($any($event.target).value)">
      @for (one of units(); track one) { <option [value]="one" [selected]="one === unit()">{{ 'flowDesigner.unit.' + one | translate }}</option> }
    </select>
  `,
  styles: `
    :host { display: flex; gap: .5rem; min-inline-size: 0; }
    :host > * { flex: 1 1 0; min-inline-size: 0; }
  `,
})
export class SpanInputComponent {
  readonly value = input<unknown>();
  /** The unit it is kept in. */
  readonly of = input<SpanUnit>('second');
  /** What counts while nothing is given. */
  readonly default = input<unknown>();
  readonly inputId = input('');
  /** The new length in the unit it is kept in; undefined for none. */
  readonly changed = output<number | undefined>();

  private readonly given = computed(() => { const value = this.value(); return typeof value === 'number' ? value : null; });
  private readonly fallback = computed(() => { const value = this.default(); return typeof value === 'number' && value > 0 ? value : null; });
  // While somebody types, "1 day" stays one of days and does not become 24 hours; a length from elsewhere is said anew.
  private typed: number | null = null;
  protected readonly unit = linkedSignal<number | null, SpanUnit>({
    source: () => this.given(),
    computation: (value, before) => (before && (value === null || value === this.typed) ? before.value : unitOf(value ?? this.fallback() ?? 0, this.of())),
  });
  protected readonly units = computed(() => ALL.slice(Math.max(ALL.indexOf(this.of()), this.unit() === 'millisecond' ? 0 : 1)));
  protected readonly number = computed(() => { const value = this.given(); return value === null ? null : this.inUnit(value); });
  protected readonly usual = computed(() => { const value = this.fallback(); return value === null ? null : String(this.inUnit(value)); });

  private inUnit(value: number): number { return Math.round((value * UNITS[this.of()] / UNITS[this.unit()]) * 1000) / 1000; }

  protected put(typed: string): void {
    const number = Number(typed);
    this.typed = typed === '' || !Number.isFinite(number) || number < 0 ? null : Math.round(number * UNITS[this.unit()] / UNITS[this.of()]);
    this.changed.emit(this.typed ?? undefined);
  }

  protected count(unit: SpanUnit): void {
    const number = this.number();
    this.unit.set(unit);
    if (number !== null) this.put(String(number));
  }
}
