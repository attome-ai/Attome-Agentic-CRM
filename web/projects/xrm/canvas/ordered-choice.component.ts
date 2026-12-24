import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ComboComponent, type ComboOption } from '@attome/base/ui';

/**
 * Things chosen in an order: the columns of a list, the figures of a chart.
 * Each can go up, down or out, and the box below adds another. `usual` names
 * what shows while nothing is chosen.
 */
@Component({
  selector: 'xrm-ordered-choice',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, TranslatePipe],
  host: { role: 'group', '[attr.aria-label]': 'label()' },
  template: `
    <span class="field-label">{{ label() }}</span>
    @if (shown().length) {
      <ol>
        @for (one of shown(); track one.value; let at = $index) {
          <li [attr.data-chosen]="one.value">
            <span dir="auto">{{ one.label }}</span>
            <button type="button" class="icon-btn icon-btn-small" data-up [disabled]="!at" [attr.aria-label]="'viewPages.up' | translate: { name: one.label }" (click)="move(at, at - 1)"><i class="las la-angle-up" aria-hidden="true"></i></button>
            <button type="button" class="icon-btn icon-btn-small" data-down [disabled]="at === shown().length - 1" [attr.aria-label]="'viewPages.down' | translate: { name: one.label }" (click)="move(at, at + 1)"><i class="las la-angle-down" aria-hidden="true"></i></button>
            <button type="button" class="icon-btn icon-btn-small" data-take-out [attr.aria-label]="'viewPages.takeOut' | translate: { name: one.label }" (click)="takeOut(at)"><i class="las la-times" aria-hidden="true"></i></button>
          </li>
        }
      </ol>
    } @else if (usual()) { <p class="muted" dir="auto">{{ usual() }}</p> }
    <!-- A fresh box after every one that was added. -->
    @for (turn of [chosen().length]; track turn) {
      <base-combo adds [options]="left()" [label]="adding()" [placeholder]="adding()" [testId]="testId()" (chosen)="add($event)" />
    }
  `,
  styles: `
    :host { display: grid; gap: .5rem; }
    ol { display: grid; gap: .25rem; margin: 0; padding: 0; list-style: none; }
    li { display: flex; align-items: center; gap: .125rem; padding-inline-start: .625rem; border: 1px solid var(--color-border); border-radius: var(--radius); font-size: var(--text-label); }
    li > span { flex: 1; min-inline-size: 0; padding-block: .25rem; overflow-wrap: anywhere; }
    p { margin: 0; font-size: var(--text-label); }
  `,
})
export class OrderedChoiceComponent {
  readonly label = input.required<string>();
  /** What the box that adds one says. */
  readonly adding = input.required<string>();
  /** Everything there is to choose from. */
  readonly options = input.required<readonly ComboOption[]>();
  /** What is chosen, by value, in its order. */
  readonly chosen = input.required<readonly string[]>();
  readonly usual = input('');
  readonly testId = input('');
  /** Another choice or another order. */
  readonly changed = output<string[]>();

  protected readonly shown = computed(() => this.chosen().map(value => this.options().find(one => one.value === value) ?? { value, label: value }));
  protected readonly left = computed(() => this.options().filter(({ value }) => !this.chosen().includes(value)));

  protected add(option: ComboOption | null): void { if (option) this.changed.emit([...this.chosen(), option.value]); }
  protected takeOut(at: number): void { this.changed.emit(this.chosen().filter((_, index) => index !== at)); }

  protected move(from: number, to: number): void {
    const order = [...this.chosen()];
    order.splice(to, 0, ...order.splice(from, 1));
    this.changed.emit(order);
  }
}
