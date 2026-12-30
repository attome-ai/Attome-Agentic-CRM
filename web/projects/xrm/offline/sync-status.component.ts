import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { AgoPipe, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { PopoverComponent } from '@attome/base/ui';
import { OfflineQueueService } from './offline-queue.service';
import { SyncService } from './sync.service';

/**
 * B18-T10: how this device stands with the server, for people who work
 * offline: only a sign while all is sent, in words while it is offline or
 * changes wait. It opens to when it last synced, and to "Sync now". Shown
 * once syncing has started for a registered device.
 */
@Component({
  selector: 'xrm-sync-status',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgoPipe, PopoverComponent, TranslatePipe],
  template: `
    @if (sync.active()) {
      <base-popover testId="sync-status" [label]="label()" [icon]="icon()" [iconOnly]="quiet()" [buttonClass]="quiet() ? 'icon-btn' : 'btn btn-sm'">
        <div class="stand">
          <strong>{{ (online() ? 'offline.status.online' : 'offline.status.offline') | translate }}</strong>
          <span data-testid="sync-status-waiting">{{ 'offline.status.waiting' | translate: { count: queue.waiting(), n: format.number(queue.waiting()) } }}</span>
          @if (sync.lastError()) { <span class="error-msg" role="alert">{{ 'offline.status.failed' | translate }}</span> }
          <span class="muted">
            @if (sync.lastSyncAt(); as at) { {{ 'offline.status.lastSync' | translate: { time: (at | ago) } }} } @else { {{ 'offline.status.never' | translate }} }
          </span>
          <button type="button" class="btn btn-sm" data-testid="sync-now" [disabled]="!online() || sync.syncing()" (click)="sync.sync()">
            <i class="las la-sync" [class.spin]="sync.syncing()" aria-hidden="true"></i>{{ (sync.syncing() ? 'offline.status.syncing' : 'offline.status.syncNow') | translate }}
          </button>
        </div>
      </base-popover>
    }
  `,
  styles: '.stand { display: grid; justify-items: start; gap: .375rem; }',
})
export class SyncStatusComponent {
  protected readonly sync = inject(SyncService);
  protected readonly queue = inject(OfflineQueueService);
  protected readonly format = inject(LocalFormat);
  private readonly lang = inject(LangService);

  protected readonly online = signal(typeof navigator === 'undefined' || navigator.onLine !== false);
  /** Nothing to say: everything on this device is sent. */
  protected readonly quiet = computed(() => this.online() && !this.queue.waiting() && !this.sync.lastError());
  protected readonly label = computed(() => {
    const [count, state] = [this.queue.waiting(), this.lang.translate(this.online() ? 'offline.status.online' : 'offline.status.offline')];
    return count ? this.lang.translate('offline.status.short', { state, n: this.format.number(count) }) : state;
  });
  protected readonly icon = computed(() => (!this.online() ? 'las la-unlink' : this.sync.lastError() ? 'las la-exclamation-triangle' : 'las la-wifi'));

  constructor() {
    const turn = () => this.online.set(navigator.onLine !== false);
    for (const event of ['online', 'offline']) globalThis.addEventListener?.(event, turn);
    inject(DestroyRef).onDestroy(() => {
      for (const event of ['online', 'offline']) globalThis.removeEventListener?.(event, turn);
    });
  }
}
