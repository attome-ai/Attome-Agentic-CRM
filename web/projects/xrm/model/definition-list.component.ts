import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { ScreenService, TranslatePipe } from '@attome/base';

/** One definition to pick: its name, how many it stands for, and a quieter line below. */
export interface DefinitionChoice { id: string; name: string; note?: string; count?: string }

/** From how many on a list gets a search box. */
const SEARCH_FROM = 8;

/**
 * The definitions of one kind beside the one being edited: the first child of
 * a `.with-list`. On a phone it is one field to choose from.
 */
@Component({
  selector: 'xrm-definition-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  host: { role: 'navigation', '[class.card]': '!screen.phone()', '[attr.aria-label]': 'label()' },
  template: `
    @if (screen.phone()) {
      <select [attr.aria-label]="label()" (change)="picked.emit($any($event.target).value)">
        @if (!known()) { <option value="" selected></option> }
        @for (one of items(); track one.id) { <option [value]="one.id" [selected]="one.id === chosen()">{{ one.count ? one.name + ' (' + one.count + ')' : one.name }}</option> }
      </select>
    } @else {
      @if (items().length > searchFrom) {
        <input type="search" class="search" autocomplete="off" data-testid="definition-search" [placeholder]="'ui.search' | translate" [attr.aria-label]="'ui.search' | translate"
               [value]="words()" (input)="words.set($any($event.target).value)" />
      }
      <ul class="pick-list">
        @for (one of found(); track one.id) {
          <li><button type="button" [attr.data-object]="one.id" [attr.aria-current]="one.id === chosen() ? 'true' : null" (click)="picked.emit(one.id)">
            <span dir="auto">{{ one.name }}@if (one.count) { <span class="count">{{ one.count }}</span> }</span>
            @if (one.note) { <small class="muted" dir="auto">{{ one.note }}</small> }
          </button></li>
        } @empty { <li class="muted">{{ 'ui.nothingFound' | translate }}</li> }
      </ul>
    }
  `,
})
export class DefinitionListComponent {
  protected readonly screen = inject(ScreenService);
  readonly items = input.required<readonly DefinitionChoice[]>();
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
}
