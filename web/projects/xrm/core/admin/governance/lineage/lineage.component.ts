import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';

import { LineageChangesComponent } from './lineage-changes.component';
import { LineageCleanupComponent } from './lineage-cleanup.component';
import { LineageUsesComponent, type LineageWanted, STEPS } from './lineage-uses.component';

const TABS = ['uses', 'changes', 'cleanup'] as const;
type Tab = (typeof TABS)[number];

/**
 * What uses what (docs/lineage.md). The address holds it all: `?node=` what
 * to begin at, `&direction=up` where it comes from, `&steps=`, `&on=` a day to
 * look back to, `&view=picture`; `?tab=changes&from=&to=` what changed
 * between two days; `?tab=cleanup&list=` what needs tidying. The last two are
 * for the compliance area.
 */
@Component({
  selector: 'xrm-lineage',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LineageChangesComponent, LineageCleanupComponent, LineageUsesComponent, MessageComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'lineage.title' | translate" [lead]="'lineage.lead' | translate" />
      @if (known()) {
        @if (all()) {
          <div role="tablist" [attr.aria-label]="'lineage.title' | translate">
            @for (one of tabs; track one) {
              <button type="button" role="tab" [id]="'lineage-tab-' + one" aria-controls="lineage-panel" [attr.aria-selected]="shown() === one" [attr.data-tab]="one" (click)="go({ tab: one === 'uses' ? null : one })">{{ 'lineage.tab.' + one | translate }}</button>
            }
          </div>
        }
        <div role="tabpanel" id="lineage-panel" [attr.aria-labelledby]="all() ? 'lineage-tab-' + shown() : null">
          @switch (shown()) {
            @case ('uses') { <xrm-lineage-uses [wanted]="wanted()" (go)="go($event)" /> }
            @case ('changes') { <xrm-lineage-changes [from]="from() ?? null" [to]="to() ?? null" (go)="go($event)" /> }
            @case ('cleanup') { <xrm-lineage-cleanup [list]="list()" (go)="go($event)" /> }
          }
        </div>
      } @else { <base-message kind="loading" /> }
    </section>
  `,
})
export class LineageComponent {
  private readonly access = inject(AccessService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly node = input<string>();
  readonly direction = input<string>();
  readonly steps = input<string>();
  readonly on = input<string>();
  readonly view = input<string>();
  readonly tab = input<string>();
  readonly from = input<string>();
  readonly to = input<string>();
  readonly list = input<string>();

  protected readonly tabs = TABS;
  /** The person's rights are known. */
  protected readonly known = signal(false);
  protected readonly all = computed(() => this.access.hasPrivilege('admin.compliance'));
  protected readonly shown = computed<Tab>(() => (this.all() ? TABS.find(one => one === this.tab()) : null) ?? 'uses');
  protected readonly wanted = computed<LineageWanted>(() => ({
    node: this.node() ?? null, direction: this.direction() === 'up' ? 'up' : 'down', steps: STEPS.find(one => String(one) === this.steps()) ?? 3,
    on: this.on() ?? null, picture: this.view() === 'picture',
  }));

  constructor() {
    this.access.ready().pipe(takeUntilDestroyed()).subscribe(() => this.known.set(true));
  }

  protected go(queryParams: Record<string, string | null>): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge' });
  }
}
