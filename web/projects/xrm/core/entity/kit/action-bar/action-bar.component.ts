import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { MenuComponent } from '@attome/base/ui';
import { ActionItemsComponent, type Outcome } from './action-items.component';

/** The custom actions that take the records selected in a list, behind one button (AE1-T5). */
@Component({
  selector: 'xrm-action-bar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ActionItemsComponent, MenuComponent, TranslatePipe],
  template: `
    <base-menu [label]="'actionBar.button' | translate" [disabled]="disabled()" testId="action-bar-open" (opened)="items.load()">
      <xrm-action-items #items [entity]="entity()" [recordIds]="recordIds()" [disabled]="disabled()"
                        (said)="outcome.set($event)" (ran)="ran.emit($event)" />
      @if (items.catalog() && !items.available().length) {
        <p class="menu-title" data-testid="action-bar-none">{{ 'actionBar.none' | translate }}</p>
      }
    </base-menu>
    @if (outcome(); as result) {
      <span class="chip" role="status" data-testid="action-bar-notice" [attr.data-tone]="result.tone">{{ result.text }}</span>
    }
  `,
  styles: ':host { display: contents; }',
})
export class ActionBarComponent {
  /** Logical name of the records' entity. */
  readonly entity = input.required<string>();
  readonly recordIds = input.required<readonly string[]>();
  readonly disabled = input(false);
  /** An action ran; the list may reload. */
  readonly ran = output<string>();

  readonly outcome = signal<Outcome | null>(null);
}
