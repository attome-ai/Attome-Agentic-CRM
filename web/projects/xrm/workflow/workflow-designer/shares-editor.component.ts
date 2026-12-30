import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { LocalFormat, TranslatePipe } from '@attome/base';

interface Share { readonly name: string; readonly weight: number }

/** How people are split: the ways by name, each with its weight and the part of everybody that makes. */
@Component({
  selector: 'xrm-shares-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    @for (one of shares(); track $index; let i = $index) {
      <div class="row" role="group" data-part="share" [attr.aria-label]="one.name">
        <input type="text" dir="auto" autocomplete="off" required data-part="name" [attr.aria-label]="'flowDesigner.shares.name' | translate" [value]="one.name" (input)="put(i, { name: $any($event.target).value })" />
        <input type="number" min="1" step="1" required data-part="weight" [attr.aria-label]="'flowDesigner.shares.weight' | translate" [value]="one.weight" (input)="weigh(i, $any($event.target).value)" />
        <span class="hint">{{ part(one) }}</span>
        <button type="button" class="icon-btn icon-btn-small" data-part="remove" [attr.aria-label]="'pickers.remove' | translate: { name: one.name }" (click)="remove(i)"><i class="las la-times" aria-hidden="true"></i></button>
      </div>
    }
    <button type="button" class="btn" data-part="add" [id]="inputId()" (click)="add()"><i class="las la-plus" aria-hidden="true"></i>{{ 'flowDesigner.shares.add' | translate }}</button>
  `,
  styles: `
    :host { display: grid; justify-items: start; gap: .5rem; min-inline-size: 0; }
    .row { display: grid; grid-template-columns: minmax(0, 1fr) 4.5rem 2.75rem auto; align-items: center; gap: .5rem; inline-size: 100%; }
    .hint { text-align: end; }
  `,
})
export class SharesEditorComponent {
  private readonly format = inject(LocalFormat);

  readonly value = input<unknown>();
  readonly inputId = input('');
  readonly changed = output<Share[] | undefined>();

  protected readonly shares = computed(() => { const value = this.value(); return Array.isArray(value) ? value as Share[] : []; });
  private readonly all = computed(() => this.shares().reduce((sum, { weight }) => sum + (Number(weight) || 0), 0));

  protected part({ weight }: Share): string { return this.format.percent(this.all() ? (Number(weight) || 0) / this.all() : 0); }
  protected put(at: number, change: Partial<Share>): void { this.changed.emit(this.shares().map((one, i) => (i === at ? { ...one, ...change } : one))); }
  protected weigh(at: number, typed: string): void { if (Number(typed) >= 1) this.put(at, { weight: Math.round(Number(typed)) }); }

  protected add(): void {
    const names = new Set(this.shares().map(({ name }) => name));
    // A, B, C, …
    const name = Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)).find(letter => !names.has(letter)) ?? '';
    this.changed.emit([...this.shares(), { name, weight: 1 }]);
  }

  protected remove(at: number): void {
    const left = this.shares().filter((_, i) => i !== at);
    this.changed.emit(left.length ? left : undefined);
  }
}
