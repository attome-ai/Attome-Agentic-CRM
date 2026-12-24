import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { TranslatePipe } from '@attome/base';

import { CopyComponent } from './copy.component';
import { ModalComponent } from './modal.component';

/** Something that can be read only this once, like a new key, with a button to copy each part of it. */
@Component({
  selector: 'base-secret-once',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CopyComponent, ModalComponent, TranslatePipe],
  template: `
    <base-modal testId="secret-once" [open]="true" [heading]="heading()" [lead]="lead() || ('ui.secretLead' | translate)" (closed)="closed.emit()">
      <dl>
        @for (one of parts(); track one.name) {
          <dt>{{ one.name }}</dt>
          <dd><code dir="ltr" [attr.data-secret]="$index">{{ one.value }}</code><base-copy [text]="one.value" /></dd>
          @if (one.note) { <dd class="hint">{{ one.note }}</dd> }
        }
      </dl>
      <button modalActions type="button" class="btn btn-primary" data-stored (click)="closed.emit()">{{ 'ui.secretStored' | translate }}</button>
    </base-modal>
  `,
  styles: `
    dl { margin: 0; }
    dt { font-size: var(--text-label); font-weight: 600; }
    dt:not(:first-child) { margin-block-start: 1rem; }
    dd { margin: .25rem 0 0; }
    dd:not(.hint) { align-items: center; display: flex; gap: .5rem; }
    code { background: var(--color-surface-muted); border-radius: var(--radius); flex: 1; min-inline-size: 0; overflow-wrap: anywhere; padding: .5rem .75rem; user-select: all; }
  `,
})
export class SecretOnceComponent {
  readonly heading = input.required<string>();
  /** What to do with it; that it is shown only once when not given. */
  readonly lead = input('');
  readonly parts = input.required<readonly { name: string; value: string; note?: string }[]>();
  readonly closed = output<void>();
}
