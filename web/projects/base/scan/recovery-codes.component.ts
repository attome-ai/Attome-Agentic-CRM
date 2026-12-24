import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';
import { TranslatePipe, saveFile } from '@attome/base';

/** One-time recovery codes with buttons to copy them or save them as a text file. */
@Component({
  selector: 'base-recovery-codes',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    <ul>
      @for (code of codes(); track code) { <li>{{ code }}</li> }
    </ul>
    <div class="rc-actions">
      <button type="button" (click)="copy()" data-testid="recovery-copy">
        {{ (copied() ? 'recoveryCodes.copied' : 'recoveryCodes.copy') | translate }}
      </button>
      <button type="button" (click)="download()" data-testid="recovery-download">{{ 'recoveryCodes.download' | translate }}</button>
    </div>
  `,
  styles: [`
    :host { display: block; }
    ul {
      list-style: none; margin: 0 0 0.75rem; padding: 0.75rem;
      display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.4rem;
      border: 1px solid var(--color-border); border-radius: var(--radius); background: var(--color-bg);
      font-family: ui-monospace, monospace; font-size: var(--text-body); text-align: center;
    }
    li { direction: ltr; }
    .rc-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; justify-content: center; margin-block-end: 0.75rem; }
  `],
})
export class RecoveryCodesComponent {
  readonly codes = input.required<readonly string[]>();
  readonly copied = signal(false);

  copy(): void {
    // Refused (no permission, plain http): the codes stay on screen to copy by hand.
    navigator.clipboard?.writeText(this.codes().join('\n')).then(() => this.copied.set(true), () => this.copied.set(false));
  }

  download(): void {
    saveFile('recovery-codes.txt', this.codes().join('\r\n') + '\r\n');
  }
}
