import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TranslatePipe, WorkspaceState } from '@attome/base';

/**
 * T5-T7 — while this tab works inside a Develop workspace, says so on every
 * page in a coloured band, with a way back to live. Shows nothing otherwise.
 */
@Component({
  selector: 'xrm-workspace-banner',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    @if (state.active(); as w) {
      <div class="notice" data-tone="warning" role="status" data-workspace-banner>
        <i class="las la-layer-group" aria-hidden="true"></i>
        <p>{{ 'workspaces.banner.inside' | translate: { name: w.name } }}</p>
        <button type="button" class="btn btn-sm" (click)="leave()">
          {{ 'workspaces.banner.leave' | translate }}
        </button>
      </div>
    }
  `,
})
export class WorkspaceBannerComponent {
  private readonly document = inject(DOCUMENT);
  readonly state = inject(WorkspaceState);

  leave(): void {
    this.state.leave();
    try {
      this.document.defaultView?.location.reload();
    } catch {
      // No reload where there is no window (tests).
    }
  }
}
