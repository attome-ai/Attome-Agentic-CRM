import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { TranslatePipe } from '@attome/base';

import type { TextChanges } from './sites.service';

/** What a page says that our text does not, and the other way round. */
@Component({
  selector: 'xrm-text-changes',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    @if (changes().added.length) {
      <h3>{{ 'webcrawl.added' | translate }}</h3>
      <ul data-added>@for (line of changes().added; track $index) { <li dir="auto">{{ line }}</li> }</ul>
    }
    @if (changes().removed.length) {
      <h3>{{ 'webcrawl.removed' | translate }}</h3>
      <ul data-removed>@for (line of changes().removed; track $index) { <li dir="auto">{{ line }}</li> }</ul>
    }
    @if (!changes().added.length && !changes().removed.length) { <p class="muted">{{ 'webcrawl.sameLines' | translate }}</p> }
  `,
  styles: `
    :host { display: grid; gap: .5rem; }
    h3, p, ul { margin: 0; }
    ul { display: grid; gap: .25rem; padding: 0; list-style: none; }
    li { padding: .375rem .75rem; border-radius: var(--radius); background: var(--color-success-soft); overflow-wrap: anywhere; }
    [data-removed] li { background: var(--color-danger-soft); }
  `,
})
export class TextChangesComponent {
  readonly changes = input.required<TextChanges>();
}
