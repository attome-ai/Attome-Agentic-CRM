import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { PageHeaderComponent } from '@attome/base/ui';

import { EarlierImportsComponent } from './files/earlier-imports.component';
import { ImportJobComponent } from './files/import-job.component';
import { ImportStartComponent } from './files/import-start.component';
import { MovesComponent } from './moves/moves.component';

const TABS = ['files', 'systems'] as const;

/**
 * Records brought in from a file (docs/imports-and-exports.md), or moved over
 * from another system (docs/moving-from-another-system.md). `?type=&id=` opens
 * one import from a file; `?type=` alone starts a new one into that type.
 */
@Component({
  selector: 'xrm-imports',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EarlierImportsComponent, ImportJobComponent, ImportStartComponent, MovesComponent, PageHeaderComponent, TranslatePipe],
  template: `
    @if (open(); as job) { <xrm-import-job [type]="job.type" [id]="job.id" [again]="again() === '1'" /> }
    @else {
      <section class="page-stack">
        <base-page-header [heading]="'imports.title' | translate" [lead]="'imports.lead' | translate" />
        <div role="tablist" [attr.aria-label]="'imports.title' | translate">
          @for (one of tabs; track one) {
            <button type="button" role="tab" [id]="'import-tab-' + one" aria-controls="import-panel" [attr.aria-selected]="shown() === one" [attr.data-tab]="one" (click)="show(one)">{{ 'imports.tab.' + one | translate }}</button>
          }
        </div>
        <div role="tabpanel" id="import-panel" class="page-stack" [attr.aria-labelledby]="'import-tab-' + shown()">
          @if (shown() === 'files') {
            <xrm-import-start [type]="type() ?? null" />
            <xrm-earlier-imports />
          } @else { <xrm-moves /> }
        </div>
      </section>
    }
  `,
})
export class ImportsComponent {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  // All of these stand in the address.
  readonly tab = input<string>();
  readonly type = input<string>();
  readonly id = input<string>();
  readonly again = input<string>();

  protected readonly tabs = TABS;
  protected readonly shown = computed(() => TABS.find(one => one === this.tab()) ?? 'files');
  protected readonly open = computed(() => { const [type, id] = [this.type(), this.id()]; return type && id ? { type, id } : null; });

  protected show(tab: (typeof TABS)[number]): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: tab === 'files' ? {} : { tab } });
  }
}
