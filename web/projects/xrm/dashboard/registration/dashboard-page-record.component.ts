import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { EntityService, entityListRoute } from '@attome/xrm/core/entity/data';
import { answerTo } from '@attome/xrm/core/query/data';

/**
 * The record of a dashboard's page. A page is designed together with its
 * dashboard, so opening one leads to that dashboard's designer; one that is
 * new, or that no dashboard has, says where pages are made.
 */
@Component({
  selector: 'xrm-dashboard-page-record',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, RouterLink, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (page.error(); as words) {
      <base-message kind="error" [text]="words" (retry)="turn.set(turn() + 1)" />
    } @else if (id() && dashboard() !== '') {
      <base-message kind="loading" />
    } @else {
      <base-message kind="empty" icon="las la-chart-bar" [heading]="(id() ? 'dashboardForm.pageAlone' : 'dashboardForm.pagesAreMade') | translate"
                    [text]="(id() ? 'dashboardForm.pageAloneText' : 'dashboardForm.pagesAreMadeText') | translate">
        <a class="btn-primary" [routerLink]="listRoute">{{ 'dashboard.viewer.goToDashboards' | translate }}</a>
      </base-message>
    }
  `,
})
export class DashboardPageRecordComponent {
  /** The page; none for a new one. */
  readonly id = input<string | null>(null);

  protected readonly listRoute = entityListRoute('attome_dashboard');
  protected readonly turn = signal(0);
  private readonly records = inject(EntityService);
  protected readonly page = answerTo(() => { this.turn(); return this.id(); }, id => this.records.get('dashboard_page', id));
  /** The dashboard it is part of; undefined until it is known, empty for none. */
  protected readonly dashboard = computed(() => { const page = this.page.value(); return page && String(page.data['dashboard_id'] ?? ''); });

  constructor() {
    const router = inject(Router);
    effect(() => {
      const [dashboard, page] = [this.dashboard(), this.id()];
      if (dashboard) void router.navigate(['/xrm/dashboard', dashboard, 'design'], { queryParams: { page }, replaceUrl: true });
    });
  }
}
