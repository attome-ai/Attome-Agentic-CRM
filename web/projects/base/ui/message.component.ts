import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { LangService } from '@attome/base';

export type MessageKind = 'loading' | 'empty' | 'error' | 'denied';

const ICONS: Record<MessageKind, string> = {
  loading: '',
  empty: 'las la-inbox',
  error: 'las la-exclamation-triangle',
  denied: 'las la-lock',
};

/**
 * What a page or a card says when it has no content to show: still loading,
 * nothing there yet, it went wrong, or this person may not see it. An error
 * always offers "Try again"; an empty list is given the button that fills it
 * (as content), so the two never look alike.
 */
@Component({
  selector: 'base-message',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'message-host' },
  template: `
    @if (kind() === 'loading') {
      <div class="message-loading" role="status" data-testid="message-loading">
        <span class="visually-hidden">{{ heading() || lang.translate('ui.loading') }}</span>
        @for (width of bars(); track $index) {
          <span class="skeleton" [style.inline-size.%]="width"></span>
        }
      </div>
    } @else {
      <div class="message" [attr.data-kind]="kind()" [attr.role]="kind() === 'error' ? 'alert' : null" [attr.data-testid]="'message-' + kind()">
        <span class="message-icon" aria-hidden="true"><i [class]="icon() || defaultIcon()"></i></span>
        <p class="message-heading">{{ shownHeading() }}</p>
        @if (shownText(); as line) {
          <p class="message-text">{{ line }}</p>
        }
        <div class="message-actions">
          @if (kind() === 'error' && canRetry()) {
            <button type="button" class="btn" data-testid="try-again" (click)="retry.emit()">
              <i class="las la-redo-alt" aria-hidden="true"></i>{{ lang.translate('ui.tryAgain') }}
            </button>
          }
          <ng-content />
        </div>
      </div>
    }
  `,
})
export class MessageComponent {
  readonly lang = inject(LangService);

  readonly kind = input<MessageKind>('empty');
  readonly heading = input<string | null | undefined>('');
  readonly text = input<string | null | undefined>('');
  readonly icon = input('');
  /** The grey bars shown while loading. */
  readonly rows = input(4);
  /** False where trying again cannot help. */
  readonly canRetry = input(true);
  readonly retry = output<void>();

  readonly defaultIcon = computed(() => ICONS[this.kind()]);
  readonly bars = computed(() => Array.from({ length: this.rows() }, (_, i) => [92, 78, 85, 64][i % 4]));
  readonly shownHeading = computed(() => this.heading() || this.lang.translate(`ui.${this.kind()}Heading`));
  readonly shownText = computed(() => this.text() || (this.kind() === 'denied' ? this.lang.translate('ui.deniedText') : ''));
}
