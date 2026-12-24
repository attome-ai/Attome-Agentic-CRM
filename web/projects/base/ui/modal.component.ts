import { ChangeDetectionStrategy, Component, ElementRef, afterRenderEffect, booleanAttribute, inject, input, output, viewChild } from '@angular/core';
import { LangService } from '@attome/base';
import { closeModalDialog, showModalDialog } from './top-layer';

let nextId = 0;

/**
 * A dialog, or (`side`) a panel along the edge of the window. Content goes
 * inside, its buttons carry `modalActions`. The focus starts in its first
 * field; the browser keeps it inside and gives it back afterwards; Escape and the cross ask to close through
 * `closed`, and whoever opened it decides by setting `open` to false.
 */
@Component({
  selector: 'base-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dialog #dialog [class]="side() ? 'side-panel' : 'dialog'" [attr.data-size]="wide() ? 'wide' : null" [attr.aria-labelledby]="titleId"
            [attr.data-testid]="testId() || null" (cancel)="$event.preventDefault(); closed.emit()">
      @if (open()) {
        <header>
          <div>
            <h2 [id]="titleId">{{ heading() }}</h2>
            @if (lead(); as line) { <p class="page-lead">{{ line }}</p> }
          </div>
          <button type="button" class="icon-btn" [attr.aria-label]="lang.translate('ui.close')" (click)="closed.emit()">
            <i class="las la-times" aria-hidden="true"></i>
          </button>
        </header>
        <div class="dialog-body"><ng-content /></div>
        <footer><ng-content select="[modalActions]" /></footer>
      }
    </dialog>
  `,
})
export class ModalComponent {
  readonly lang = inject(LangService);
  readonly open = input.required<boolean>();
  readonly heading = input.required<string>();
  readonly lead = input<string | null | undefined>('');
  readonly side = input(false, { transform: booleanAttribute });
  readonly wide = input(false, { transform: booleanAttribute });
  readonly testId = input('');
  readonly closed = output<void>();

  readonly titleId = `modal-title-${++nextId}`;
  private readonly dialog = viewChild<ElementRef<HTMLDialogElement>>('dialog');

  constructor() {
    // Once it is drawn, so that its first field is there to take the focus.
    afterRenderEffect(() => {
      const dialog = this.dialog()?.nativeElement;
      const open = this.open();
      if (!dialog) return;
      if (open) showModalDialog(dialog);
      else closeModalDialog(dialog);
    });
  }
}
