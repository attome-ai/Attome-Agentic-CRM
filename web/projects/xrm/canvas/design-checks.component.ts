import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { TranslatePipe } from '@attome/base';

/** One thing left to look at in a design, in words; an `error` keeps it from being used. */
export interface DesignCheck {
  readonly key: string;
  readonly level: 'error' | 'warning';
  readonly words: string;
  /** Leads to it. */
  readonly show?: () => void;
}

/** What is left to do in a design, each thing a way to where it is: `<xrm-design-checks [checks]="…" />`. */
@Component({
  selector: 'xrm-design-checks',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    @if (checks().length) {
      <h2>{{ heading() || ('canvas.checks' | translate) }}</h2>
      <ul>
        @for (check of checks(); track $index) {
          <li [attr.data-check]="check.key">
            <i [class]="check.level === 'error' ? 'las la-exclamation-circle' : 'las la-exclamation-triangle'" [attr.data-level]="check.level" aria-hidden="true"></i>
            @if (check.show; as show) { <button type="button" class="btn-text" (click)="show()">{{ check.words }}</button> } @else { <span>{{ check.words }}</span> }
          </li>
        }
      </ul>
    }
  `,
  styles: [`
    :host { display: grid; gap: .75rem; }
    :host:not(:has(> *)) { display: none; }
    h2 { margin: 0; font-size: var(--text-section); }
    ul { display: grid; gap: .5rem; margin: 0; padding: 0; list-style: none; }
    li { display: flex; align-items: flex-start; gap: .5rem; min-inline-size: 0; font-size: var(--text-label); overflow-wrap: anywhere; }
    i { flex: none; font-size: 1.0625rem; line-height: 1.25rem; }
    [data-level='error'] { color: var(--color-danger); }
    [data-level='warning'] { color: var(--color-warning); }
  `],
})
export class DesignChecksComponent {
  readonly checks = input.required<readonly DesignCheck[]>();
  /** What the list is called, where "Before you publish" is not what comes next. */
  readonly heading = input('');
}
