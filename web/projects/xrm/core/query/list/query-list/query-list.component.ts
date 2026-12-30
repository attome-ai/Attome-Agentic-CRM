import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { type ApiError, LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, MenuComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { ChangesetContextService } from '@attome/xrm/core/admin/data';
import { isLockedLayer, layerName } from '@attome/xrm/core/generic/components';
import { QueryAdminService, type QueryMeta } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';

/** Every query this deployment holds, found by its name, its record type or where it comes from. */
@Component({
  selector: 'xrm-query-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MenuComponent, PageHeaderComponent, RouterLink, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'queryPages.title' | translate" [lead]="'queryPages.lead' | translate">
        <a class="btn" routerLink="/xrm/admin/queries/new"><i class="las la-code" aria-hidden="true"></i>{{ 'queryPages.add' | translate }}</a>
        @if (queries()?.length) { <a class="btn-primary" routerLink="/xrm/admin/queries/builder"><i class="las la-plus" aria-hidden="true"></i>{{ 'queryPages.build' | translate }}</a> }
      </base-page-header>
      @if (failed(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }

      <base-data-table [columns]="columns()" [rows]="queries()" [error]="error()" sort="name" [label]="'queryPages.title' | translate" testId="queries"
                       [emptyHeading]="'queryPages.none' | translate" [emptyText]="'queryPages.noneText' | translate" (retry)="load()">
        <a emptyAction class="btn-primary" routerLink="/xrm/admin/queries/builder">{{ 'queryPages.build' | translate }}</a>
        <ng-template [baseRowActions]="queries()" let-row>
          <base-menu [label]="'ui.actions' | translate" icon="las la-ellipsis-h" iconOnly buttonClass="icon-btn">
            <a role="menuitem" [routerLink]="['/xrm/admin/queries', row.id]"><i class="las la-pen" aria-hidden="true"></i>{{ 'queryPages.open' | translate }}</a>
            @if (!locked(row)) {
              <button type="button" role="menuitem" class="danger" (click)="remove(row)"><i class="las la-trash" aria-hidden="true"></i>{{ 'queryPages.delete' | translate }}</button>
            }
          </base-menu>
        </ng-template>
      </base-data-table>
    </section>
  `,
})
export class QueryListComponent {
  private readonly lang = inject(LangService);
  private readonly api = inject(QueryAdminService);
  private readonly dialog = inject(DialogService);
  private readonly names = inject(EntityNames);
  private readonly changesets = inject(ChangesetContextService);

  readonly queries = signal<QueryMeta[] | null>(null);
  readonly error = signal<string | null>(null);
  readonly failed = signal<string | null>(null);

  readonly columns = computed<DataColumn<QueryMeta>[]>(() => [
    { key: 'name', label: this.lang.translate('queryPages.name'), value: row => this.name(row), link: row => ['/xrm/admin/queries', row.id] },
    { key: 'entity_logical_name', label: this.lang.translate('queryPages.type'), choose: this.lang.translate('queryPages.allTypes'),
      value: row => (row.entity_logical_name ? this.names.label(row.entity_logical_name) : '') },
    { key: 'owner_layer', label: this.lang.translate('queryPages.layer'), choose: this.lang.translate('queryPages.allLayers'),
      value: row => layerName(this.lang, row.owner_layer), wideOnly: true },
  ]);

  constructor() { this.load(); }

  /** Deleting one that came with an app would be refused. */
  protected locked(row: QueryMeta): boolean { return isLockedLayer(this.changesets, row.owner_layer); }

  load(): void {
    this.error.set(null);
    this.api.listQueries().subscribe({
      next: queries => this.queries.set(queries),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  async remove(row: QueryMeta): Promise<void> {
    this.failed.set(null);
    const sure = await this.dialog.confirm({
      title: this.lang.translate('queryPages.deleteAsk', { name: this.name(row) }),
      message: this.lang.translate('queryPages.deleteText'),
      confirmText: this.lang.translate('queryPages.delete'),
      variant: 'danger',
    });
    if (!sure) return;
    this.api.deleteQuery(row.id).subscribe({
      next: () => this.queries.update(all => all?.filter(one => one.id !== row.id) ?? null),
      error: (e: ApiError) => this.failed.set(this.lang.errorText(e)),
    });
  }

  private name(row: QueryMeta): string { return this.names.shipped(row.name, row.entity_logical_name); }
}
