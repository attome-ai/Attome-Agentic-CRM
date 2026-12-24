import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { LangService, ScreenService } from '@attome/base';

/** One thing to pick: its name, how many it stands for, a quieter line below, and what is wrong with it. */
export interface PickChoice { id: string; name: string; note?: string; count?: string; problem?: string }

/** From how many on a list gets a search box. */
const SEARCH_FROM = 8;

/**
 * The things of one kind beside the one that is open: the first child of a
 * `.with-list`. On a phone it is one field to choose from.
 */
@Component({
  selector: 'base-pick-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'navigation', '[class.card]': '!screen.phone()', '[attr.aria-label]': 'label()' },
  template: `
    @if (screen.phone()) {
      <select [attr.aria-label]="label()" (change)="picked.emit($any($event.target).value)">
        @if (!known()) { <option value="" selected></option> }
        @for (one of items(); track one.id) { <option [value]="one.id" [selected]="one.id === chosen()">{{ inOneLine(one) }}</option> }
      </select>
    } @else {
      @if (items().length > searchFrom) {
        <input type="search" class="search" autocomplete="off" data-testid="pick-search" [placeholder]="lang.translate('ui.search')" [attr.aria-label]="lang.translate('ui.search')"
               [value]="words()" (input)="words.set($any($event.target).value)" />
      }
      <ul class="pick-list">
        @for (one of found(); track one.id) {
          <li><button type="button" [attr.data-object]="one.id" [attr.aria-current]="one.id === chosen() ? 'true' : null" (click)="picked.emit(one.id)">
            <span dir="auto">{{ one.name }}@if (one.count) {&ngsp;<span class="count">{{ one.count }}</span> }</span>
            @if (one.note) { <small class="muted" dir="auto">{{ one.note }}</small> }
            @if (one.problem) { <small class="field-error" dir="auto">{{ one.problem }}</small> }
          </button></li>
        } @empty { <li class="muted">{{ lang.translate('ui.nothingFound') }}</li> }
      </ul>
    }
  `,
})
export class PickListComponent {
  protected readonly lang = inject(LangService);
  protected readonly screen = inject(ScreenService);
  readonly items = input.required<readonly PickChoice[]>();
  readonly chosen = input<string | null>(null);
  readonly label = input.required<string>();
  readonly picked = output<string>();

  protected readonly searchFrom = SEARCH_FROM;
  protected readonly words = signal('');
  protected readonly known = computed(() => this.items().some(one => one.id === this.chosen()));
  protected readonly found = computed(() => {
    const words = this.words().trim().toLowerCase();
    return this.items().filter(one => !words || `${one.name} ${one.note ?? ''}`.toLowerCase().includes(words));
  });

  protected inOneLine({ name, count, problem }: PickChoice): string { return [count ? `${name} (${count})` : name, ...(problem ? [problem] : [])].join(' – '); }
}
