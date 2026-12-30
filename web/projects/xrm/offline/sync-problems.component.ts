import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { SyncService } from './sync.service';
import { UnsavedChangesComponent } from './unsaved-changes.component';

/**
 * B18-T14: says on every page that something changed offline is not saved
 * yet, with the way to it. Shows nothing while every change went through.
 */
@Component({
  selector: 'xrm-offline-problems',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe, UnsavedChangesComponent],
  template: `
    @if (sync.problems().length; as count) {
      <div class="notice" data-tone="warning" role="status" data-testid="offline-problems">
        <i class="las la-exclamation-triangle" aria-hidden="true"></i>
        <p>{{ 'offline.unsaved.notice' | translate: { count, n: format.number(count) } }}</p>
        <button type="button" class="btn btn-sm" data-testid="offline-problems-open" (click)="open.set(true)">{{ 'offline.unsaved.look' | translate }}</button>
      </div>
      @defer (when open()) { <xrm-unsaved-changes [(open)]="open" /> }
    }
  `,
})
export class SyncProblemsComponent {
  protected readonly sync = inject(SyncService);
  protected readonly format = inject(LocalFormat);
  protected readonly open = signal(false);
}
