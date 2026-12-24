import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, TemplateRef, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Observable, catchError, forkJoin, map, of, switchMap } from 'rxjs';
import { ApiError, LangService, type Page, SdkService, TranslatePipe, newId } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import type { EntityRecord } from '@attome/xrm';
import { EntityService, entityListRoute } from '@attome/xrm/core/entity/data';
// AA14-T6: used only inside `@defer`, so Angular loads it on demand.
import { DashboardViewerComponent } from '@attome/xrm/dashboard';

const DASHBOARD = 'attome_dashboard';

/**
 * A live dashboard inside another page: the one `dashboardId` names, or those
 * that carry one of `tags`. When several do, a menu above it switches between
 * them; when none does, `emptyTemplate` is shown, or a card that leads to the
 * dashboards.
 */
@Component({
  selector:   'attome-dashboard-embed',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports:    [DashboardViewerComponent, MessageComponent, NgTemplateOutlet, RouterLink, TranslatePipe],
  templateUrl: './dashboard-embed.component.html',
})
export class DashboardEmbedComponent implements OnInit {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);
  private readonly entities = inject(EntityService);

  protected readonly listRoute = entityListRoute(DASHBOARD);
  protected readonly fieldId = `dashboard-${newId()}`;

  readonly dashboardId = input<string | null>(null);
  /** A dashboard with any of these tags is shown. */
  readonly tags = input<string[]>([]);
  /** Whether the dashboard goes without a heading of its own. */
  readonly embedded = input(true);
  /** Shown instead of the card when there is no dashboard. */
  readonly emptyTemplate = input<TemplateRef<unknown> | null>(null);

  readonly loading    = signal(false);
  readonly error      = signal<string | null>(null);
  readonly matches    = signal<readonly EntityRecord[]>([]);
  readonly selectedId = signal<string | null>(null);
  /** It was looked for, and there is none: nothing went wrong. */
  readonly emptyState = signal(false);

  ngOnInit(): void {
    const direct = this.dashboardId();
    if (direct) this.selectedId.set(direct);
    else this.look();
  }

  protected look(): void {
    const tags = this.tags();
    this.error.set(null);
    if (!tags.length) {
      this.emptyState.set(true);
      return;
    }
    this.loading.set(true);
    forkJoin(tags.map(tag => this.tagged(tag))).subscribe({
      next: found => {
        const all = [...new Map(found.flat().map(one => [one.id, one])).values()];
        this.loading.set(false);
        this.matches.set(all);
        this.selectedId.set(all.at(0)?.id ?? null);
        this.emptyState.set(!all.length);
      },
      error: (e: ApiError) => {
        this.loading.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }

  /** The dashboards that carry a tag; none when nobody uses the tag, or this person may not see any. */
  private tagged(name: string): Observable<readonly EntityRecord[]> {
    return this.sdk.get<Page<{ id: string; name: string }>>('/api/v1/tags/suggest', { query: { q: name } }).pipe(
      map(({ items }) => items.find(tag => tag.name.toLowerCase() === name.toLowerCase())),
      switchMap(tag => tag
        ? this.entities.list(DASHBOARD, { filters: [{ field: 'id', op: 'tagged', value: tag.id }], limit: 50 }).pipe(map(found => found.data))
        : of([])),
      catchError((e: ApiError) => {
        if (e.status === 403) return of([]);
        throw e;
      }),
    );
  }

  selectDashboard(id: string): void { this.selectedId.set(id); }
}
