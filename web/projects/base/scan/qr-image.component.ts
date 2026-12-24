import { ChangeDetectionStrategy, Component, effect, input, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { renderCode } from './code-render';

/**
 * A QR code of `text`, drawn in the browser (the text never leaves it, so it
 * may be a secret such as an authenticator key). Shows nothing when the code
 * cannot be drawn: the page keeps its written alternative beside it.
 */
@Component({
  selector: 'base-qr-image',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    @if (image(); as src) {
      <img [src]="src" [alt]="'qrImage.alt' | translate" width="184" height="184" data-testid="qr-image" />
    }
  `,
  styles: [`
    :host { display: block; text-align: center; margin-block: 0.75rem; }
    /* A scanner needs dark on light, in the dark theme too. */
    img { padding: 0.6rem; border-radius: var(--radius); background: var(--color-qr-paper, var(--color-bg-alt)); }
  `],
})
export class QrImageComponent {
  readonly text = input.required<string>();
  readonly image = signal<string | null>(null);

  constructor() {
    effect(() => {
      const text = this.text();
      this.image.set(null);
      renderCode('qr', text).then(
        svg => {
          if (text === this.text()) this.image.set(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
        },
        () => { /* the key is written beside the code */ },
      );
    });
  }
}
