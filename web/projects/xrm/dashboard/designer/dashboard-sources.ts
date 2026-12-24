import { Injectable, computed, inject, signal } from '@angular/core';
import { type ApiError, LangService, compareText } from '@attome/base';
import type { ComboOption } from '@attome/base/ui';
import type { EntityRecord } from '@attome/xrm';
import { Wanted } from '@attome/xrm/canvas';
import { AdminService, MenuService, listedType } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { type AvailableView, QueryAdminService, type QueryMeta, ViewAdminService } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { nameIn } from '@attome/xrm/dashboard';
import { type Metric, MetricService } from '@attome/xrm/dashboard/data';
import { type Observable, catchError, map, of, throwError } from 'rxjs';

/** Lists that show inside a record. */
const INSIDE_A_RECORD = / \(Related\)$/;

/** What somebody may not list counts as `instead`; any other fault stays one. */
function orElse<T>(read: Observable<T>, instead: () => T): Observable<T> {
  return read.pipe(catchError((e: ApiError) => (e.status === 403 ? of(instead()) : throwError(() => e))));
}

/**
 * What widgets can show, by its real name, each kind read once it is wanted.
 * Dashboards are also designed by people who administer nothing: they choose
 * from the record types of their own menu.
 */
@Injectable()
export class DashboardSources {
  private readonly lang = inject(LangService);
  private readonly names = inject(EntityNames);
  private readonly menu = inject(MenuService);
  private readonly admin = inject(AdminService);
  private readonly viewAdmin = inject(ViewAdminService);
  private readonly queryAdmin = inject(QueryAdminService);
  private readonly metricList = inject(MetricService);
  private readonly entities = inject(EntityService);

  readonly types = new Wanted<ComboOption>(() => orElse(
    this.admin.listEntities().pipe(map(all => all.filter(({ is_active }) => is_active !== false).map(({ logicalname, name }) => ({ value: logicalname, label: name || logicalname })))),
    () => [...new Set(this.menu.pages().map(({ route }) => listedType(route)).filter(type => !!type))].map(type => ({ value: type ?? '', label: this.names.label(type ?? '') })),
  ), this.lang);
  readonly queries = new Wanted<QueryMeta>(() => orElse(this.queryAdmin.listQueries(), () => []), this.lang);
  readonly metrics = new Wanted<Metric>(() => this.metricList.all(), this.lang);
  readonly dashboards = new Wanted<EntityRecord>(() => this.entities.list('attome_dashboard', { limit: 200, sorts: [{ field: 'name', dir: 'asc' }] }).pipe(map(({ data }) => data)), this.lang);
  private readonly lists = signal<ReadonlyMap<string, Wanted<AvailableView>>>(new Map());

  // ── To choose from, by name ──────────────────────────────────

  readonly typeOptions = computed(() => {
    const types = this.types.all();
    // Two apps may call their own record types the same; there the API name tells them apart.
    const twice = new Set(types?.map(({ label }) => label).filter((label, at, all) => all.indexOf(label) !== at));
    return this.sorted(types?.map(one => ({ ...one, note: twice.has(one.label) ? one.value : '' })));
  });
  readonly queryOptions = computed(() => this.sorted(this.queries.all()?.filter(({ is_active }) => is_active)
    .map(query => ({ value: query.id, label: this.names.shipped(query.name, query.entity_logical_name), note: query.entity_logical_name ? this.names.label(query.entity_logical_name) : '' }))));
  readonly metricOptions = computed(() => this.sorted(this.metrics.all()?.map(({ id, name }) => ({ value: id, label: this.names.shipped(name) }))));
  readonly dashboardOptions = computed(() => this.sorted(this.dashboards.all()?.filter(({ data }) => data['is_template'] !== true).map(({ id, data }) => ({ value: id, label: nameIn(data, this.lang.current()) }))));

  /** The lists there are for a record type; read by `needLists`. */
  listOptions(entity: string): ComboOption[] | null {
    return this.sorted(this.lists().get(entity)?.all()?.filter(({ name }) => !INSIDE_A_RECORD.test(name)).map(({ id, name }) => ({ value: id, label: this.names.shipped(name, entity) })));
  }
  listError(entity: string): string | null { return this.lists().get(entity)?.error() ?? null; }

  needLists(entity: string): void {
    if (!this.lists().has(entity)) this.lists.update(all => new Map(all).set(entity, new Wanted(() => this.viewAdmin.listAvailable(entity), this.lang)));
    this.lists().get(entity)?.need();
  }

  // ── What something is called ─────────────────────────────────

  /** Several records of a type, as the menu calls them. */
  typeName(entity: string): string { return this.menu.listName(entity) || this.names.label(entity); }
  typeLabel(entity: string): string { return this.types.all()?.find(({ value }) => value === entity)?.label ?? this.names.label(entity); }
  metricName(id: string): string { return this.metricOptions()?.find(({ value }) => value === id)?.label ?? ''; }
  /** A list or a query, as far as it was read. */
  rowsName(id: string): string {
    for (const entity of this.lists().keys()) {
      const list = this.listOptions(entity)?.find(({ value }) => value === id);
      if (list) return list.label;
    }
    return this.queryOptions()?.find(({ value }) => value === id)?.label ?? '';
  }

  private sorted<T extends ComboOption>(options: T[] | undefined): T[] | null {
    const locale = this.lang.intlLocale();
    return options?.sort((a, b) => compareText(a.label, b.label, locale)) ?? null;
  }
}
