import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import type { EntityRecord } from '@attome/xrm';
import { EntityService, entityFormRoute, entityListRoute } from '@attome/xrm/core/entity/data';
import { DashboardService } from '@attome/xrm/dashboard/data';
import { nameIn } from '../../viewer/words/dashboard-words';

const DASHBOARD = 'attome_dashboard';

/**
 * Dashboards to begin with: those somebody marked as a template. Using one
 * makes a copy that belongs to the person who asked for it, as a draft.
 */
@Component({
  selector:   'attome-dashboard-template-gallery',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, RouterLink, TranslatePipe],
  templateUrl: './dashboard-template-gallery.component.html',
  styles: `
    .card { display: flex; flex-direction: column; gap: .5rem; }
    h2, p { margin: 0; }
    .card > button { margin-block-start: auto; align-self: start; }
  `,
})
export class DashboardTemplateGalleryComponent implements OnInit {
  private readonly lang = inject(LangService);
  private readonly entities = inject(EntityService);
  private readonly dashboards = inject(DashboardService);
  private readonly router = inject(Router);

  protected readonly listRoute = entityListRoute(DASHBOARD);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  /** Why no copy could be made; the templates stay. */
  protected readonly fault = signal('');
  readonly templates = signal<readonly EntityRecord[]>([]);
  /** The template that is being copied. */
  readonly cloning = signal<string | null>(null);

  ngOnInit(): void { this.load(); }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.entities.list(DASHBOARD, { filters: [{ field: 'is_template', op: 'eq', value: 'true' }] }).subscribe({
      next: found => {
        this.templates.set(found.data);
        this.loading.set(false);
      },
      error: (e: ApiError) => {
        this.error.set(this.lang.errorText(e));
        this.loading.set(false);
      },
    });
  }

  useAsTemplate(id: string): void {
    this.cloning.set(id);
    this.fault.set('');
    this.dashboards.clone(id).subscribe({
      next: copy => {
        this.cloning.set(null);
        void this.router.navigate(entityFormRoute(DASHBOARD), { queryParams: { id: copy.id } });
      },
      error: (e: ApiError) => {
        this.cloning.set(null);
        this.fault.set(this.lang.errorText(e));
      },
    });
  }

  protected nameOf({ data }: EntityRecord): string { return nameIn(data, this.lang.current()); }

  protected aboutOf({ data }: EntityRecord): string {
    return String((this.lang.current() === 'ar' && data['description_ar']) || data['description'] || '');
  }
}
