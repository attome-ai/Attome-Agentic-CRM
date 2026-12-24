import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';

/** `<base-copy [text]="path" />`: puts a text on the clipboard and says so. */
@Component({
  selector: 'base-copy',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    @let words = (copied() === text() ? 'ui.copied' : 'ui.copy') | translate;
    <button type="button" class="icon-btn icon-btn-small" [attr.aria-label]="words" [title]="words" (click)="copy()">
      <i [class]="copied() === text() ? 'las la-check' : 'las la-copy'" aria-hidden="true"></i>
    </button>
    <span class="visually-hidden" role="status">{{ copied() === text() ? words : '' }}</span>
  `,
  styles: ':host { display: inline-flex; vertical-align: middle; }',
})
export class CopyComponent {
  readonly text = input.required<string>();
  protected readonly copied = signal<string | null>(null);

  protected copy(): void {
    const text = this.text();
    // Refused (no permission, plain http): the text stays on screen to copy by hand.
    navigator.clipboard?.writeText(text).then(() => this.copied.set(text), () => this.copied.set(null));
  }
}
