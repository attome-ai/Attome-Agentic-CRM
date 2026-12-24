import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { DuplicatesService } from '@attome/xrm/core/admin/data';

/**
 * A15-T10: the note after a merge, with Undo
 * (`POST /api/v1/{entity}/merges/{merge_id}/undo`). The server refuses the
 * undo once the survivor has changed since the merge (409); the bar then
 * says so instead of retrying.
 */
@Component({
  selector: 'xrm-merge-undo-bar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    <div class="notice" data-merge-undo [attr.data-tone]="error() ? 'danger' : 'good'" [attr.role]="error() ? 'alert' : 'status'">
      <i [class]="error() ? 'las la-exclamation-circle' : 'las la-check-circle'" aria-hidden="true"></i>
      <p>{{ error() ?? ('mergeDialog.done' | translate) }}</p>
      @if (!error()) {
        <button type="button" class="btn btn-sm" data-merge-undo-button [disabled]="busy()" (click)="undo()">
          {{ (busy() ? 'mergeDialog.undoing' : 'mergeDialog.undo') | translate }}
        </button>
      }
      <button type="button" class="icon-btn" [attr.aria-label]="'ui.close' | translate" (click)="closed.emit()"><i class="las la-times" aria-hidden="true"></i></button>
    </div>
  `,
  styles: ':host { display: contents; }',
})
export class MergeUndoBarComponent {
  private readonly svc = inject(DuplicatesService);
  private readonly lang = inject(LangService);

  readonly entity = input.required<string>();
  readonly mergeId = input.required<string>();
  readonly undone = output<void>();
  readonly closed = output<void>();

  readonly busy = signal(false);
  readonly error = signal<string | null>(null);

  undo(): void {
    this.busy.set(true);
    this.svc.undoMerge(this.entity(), this.mergeId()).subscribe({
      next: () => {
        this.busy.set(false);
        this.undone.emit();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.error.set(e.status === 409 ? this.lang.translate('mergeDialog.undoRefused') : this.lang.errorText(e));
      },
    });
  }
}
