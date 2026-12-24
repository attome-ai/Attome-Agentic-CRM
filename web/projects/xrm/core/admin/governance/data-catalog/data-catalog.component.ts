import {
  ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, input, signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { DayPipe, LangService, LocalNumberPipe, MomentPipe, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import type { ApiError } from '@attome/base';
import {
  DataCatalogService, type CatalogEntityDetail, type CatalogEntitySummary,
} from '@attome/xrm/core/admin/data';
import { GovernanceNavComponent } from '../nav/governance-nav.component';
import { ProfilePanelComponent } from './profile-panel.component';
import { CatalogSearchComponent } from './catalog-search.component';
import { PersonalDataMapComponent } from './personal-data-map.component';
import { RequestAccessButtonComponent } from './request-access-button.component';

/** L4-T6: the catalogue's views: the entity browser, every asset, and the personal data map. */
export const CATALOG_VIEWS = ['entities', 'assets', 'personal'] as const;
export type CatalogView = (typeof CATALOG_VIEWS)[number];

/** `attribute_info.data_classification`'s vocabulary
 * (P-data-protection-governance §4). */
export const DATA_CLASSIFICATIONS = ['general', 'personal', 'sensitive_special_category'] as const;

/**
 * U19 / M18 — the data catalog browser over `/api/v1/catalog/entities*`:
 * a searchable entity list (by name or classification) and one entity's
 * aggregated detail — fields with their classification, lineage (which
 * queries, workflows, dashboards and rules read it), the nightly usage
 * rollup, glossary terms, and the latest data profile (L6-T7). `?entity=<logicalname>` deep-links the
 * detail (bound through `withComponentInputBinding()`).
 */
@Component({
  selector: 'xrm-data-catalog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CatalogSearchComponent, DayPipe, FormsModule, GovernanceNavComponent, LocalNumberPipe, MessageComponent, MomentPipe, PageHeaderComponent, PersonalDataMapComponent, ProfilePanelComponent, RequestAccessButtonComponent, StatusComponent, TranslatePipe,
  ],
  styleUrls: ['../governance.css', './data-catalog.component.css'],
  templateUrl: './data-catalog.component.html',
})
export class DataCatalogComponent implements OnInit {
  private readonly lang = inject(LangService);
  private readonly svc = inject(DataCatalogService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  /** Query param `?entity=` — the entity whose detail is open on load. */
  readonly entity = input<string | undefined>(undefined);
  /** Query param `?view=` — `assets` or `personal`; the entity browser otherwise. */
  readonly view = input<string | undefined>(undefined);

  readonly views = CATALOG_VIEWS;
  readonly tab = signal<CatalogView>('entities');

  readonly classifications = DATA_CLASSIFICATIONS;

  readonly query = signal('');
  readonly classification = signal('');
  readonly items = signal<CatalogEntitySummary[]>([]);
  readonly total = signal(0);
  /** One-based (D-347, D-793) — this endpoint's first page is 1. */
  readonly page = signal(1);
  readonly pageSize = 50;
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);

  readonly selected = signal<string | null>(null);
  readonly detail = signal<CatalogEntityDetail | null>(null);
  readonly detailLoading = signal(false);
  readonly detailError = signal<string | null>(null);

  readonly pages = computed(() => Math.max(1, Math.ceil(this.total() / this.pageSize)));

  ngOnInit(): void {
    const view = this.view();
    if (view === 'assets' || view === 'personal') this.tab.set(view);
    this.search();
    const initial = this.entity();
    if (initial) this.openDetail(initial, false);
  }

  /** New search from the first page. */
  search(): void {
    this.page.set(1);
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.svc.searchEntities(
      { q: this.query(), classification: this.classification() || undefined },
      this.page(), this.pageSize,
    ).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: res => { this.items.set(res.items); this.total.set(res.total); this.loading.set(false); },
      error: (e: ApiError) => { this.error.set(this.lang.errorText(e)); this.loading.set(false); },
    });
  }

  goToPage(page: number): void {
    if (page < 1 || page > this.pages()) return;
    this.page.set(page);
    this.load();
  }

  setClassification(value: string): void {
    this.classification.set(value);
    this.search();
  }

  /** Opens one entity's detail and records it in the URL so it can be shared. */
  openDetail(logicalname: string, updateUrl = true): void {
    this.selected.set(logicalname);
    this.detail.set(null);
    this.detailLoading.set(true);
    this.detailError.set(null);
    if (updateUrl) {
      void this.router.navigate([], { queryParams: { entity: logicalname }, queryParamsHandling: 'merge' });
    }
    this.svc.getEntity(logicalname).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: d => { this.detail.set(d); this.detailLoading.set(false); },
      error: (e: ApiError) => { this.detailError.set(this.lang.errorText(e)); this.detailLoading.set(false); },
    });
  }

  /** Switches view and records it in the URL so it can be shared. */
  setTab(view: CatalogView): void {
    this.tab.set(view);
    void this.router.navigate([], {
      queryParams: { view: view === 'entities' ? null : view }, queryParamsHandling: 'merge',
    });
  }

  closeDetail(): void {
    this.selected.set(null);
    this.detail.set(null);
    void this.router.navigate([], { queryParams: { entity: null }, queryParamsHandling: 'merge' });
  }
}
