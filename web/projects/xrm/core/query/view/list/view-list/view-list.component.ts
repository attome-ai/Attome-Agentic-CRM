import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { type ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, type DataColumn, DataTableComponent, MenuComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { ChangesetContextService } from '@attome/xrm/core/admin/data';
import { isLockedLayer, layerName } from '@attome/xrm/core/generic/components';
import { ViewAdminService, type ViewDetail } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { catchError, firstValueFrom, of } from 'rxjs';

/** Every view of every record type, sorted by record type; the row's menu opens the list it shows. */
@Component({
  selector: 'xrm-view-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, MenuComponent, PageHeaderComponent, RouterLink, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'viewPages.title' | translate" [lead]="'viewPages.lead' | translate">
        @if (views()?.length) { <a class="btn-primary" routerLink="/xrm/admin/views/new"><i class="las la-plus" aria-hidden="true"></i>{{ 'viewPages.add' | translate }}</a> }
      </base-page-header>
      @if (failed(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }

      <base-data-table [columns]="columns()" [rows]="views()" [error]="error()" sort="entity_name" [label]="'viewPages.title' | translate" testId="views"
                       [emptyHeading]="'viewPages.none' | translate" [emptyText]="'viewPages.noneText' | translate" (retry)="load()">
        <a emptyAction class="btn-primary" routerLink="/xrm/admin/views/new">{{ 'viewPages.add' | translate }}</a>
        <ng-template [baseCell]="views()" column="name" let-row>
          <a class="cell-link" [routerLink]="['/xrm/admin/views', row.id]" dir="auto">{{ name(row) }}</a>
          @if (row.is_default) { <span class="badge">{{ 'viewPages.main' | translate }}</span> }
        </ng-template>
        <ng-template [baseRowActions]="views()" let-row>
          <base-menu [label]="'ui.actions' | translate" icon="las la-ellipsis-h" iconOnly buttonClass="icon-btn">
            <a role="menuitem" [routerLink]="['/xrm/admin/views', row.id]"><i class="las la-pen" aria-hidden="true"></i>{{ 'queryPages.open' | translate }}</a>
            <a role="menuitem" [routerLink]="['/xrm/entity', row.entity_name, 'list']" [queryParams]="{ view: row.id }"><i class="las la-table" aria-hidden="true"></i>{{ 'viewPages.see' | translate }}</a>
            <a role="menuitem" routerLink="/xrm/admin/views/new" [queryParams]="{ copy: row.id }"><i class="las la-copy" aria-hidden="true"></i>{{ 'queryPages.copy' | translate }}</a>
            @if (!locked(row)) {
              <button type="button" role="menuitem" class="danger" (click)="remove(row)"><i class="las la-trash" aria-hidden="true"></i>{{ 'queryPages.delete' | translate }}</button>
            }
          </base-menu>
        </ng-template>
      </base-data-table>
    </section>
  `,
})
export class ViewListComponent {
  private readonly lang = inject(LangService);
  private readonly api = inject(ViewAdminService);
  private readonly dialog = inject(DialogService);
  private readonly names = inject(EntityNames);
  private readonly format = inject(LocalFormat);
  private readonly changesets = inject(ChangesetContextService);

  readonly views = signal<ViewDetail[] | null>(null);
  readonly error = signal<string | null>(null);
  readonly failed = signal<string | null>(null);

  readonly columns = computed<DataColumn<ViewDetail>[]>(() => [
    { key: 'name', label: this.lang.translate('viewPages.name'), value: row => this.name(row) },
    { key: 'entity_name', label: this.lang.translate('viewPages.type'), choose: this.lang.translate('queryPages.allTypes'),
      value: row => this.names.label(row.entity_name) },
    { key: 'kind', label: this.lang.translate('viewPages.kind'), choose: this.lang.translate('viewPages.allKinds'),
      value: row => this.lang.translate(`recordList.as.${row.kind}`) },
    { key: 'owner_layer', label: this.lang.translate('queryPages.layer'), choose: this.lang.translate('queryPages.allLayers'),
      value: row => layerName(this.lang, row.owner_layer), wideOnly: true },
  ]);

  constructor() { this.load(); }

  protected name(row: ViewDetail): string { return this.names.shipped(row.name, row.entity_name); }
  /** Deleting one that came with an app would be refused. */
  protected locked(row: ViewDetail): boolean { return isLockedLayer(this.changesets, row.owner_layer); }

  load(): void {
    this.error.set(null);
    this.api.list().subscribe({
      next: views => this.views.set(views),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  /** Asks first, and says which dashboards and menu entries show it. */
  async remove(row: ViewDetail): Promise<void> {
    this.failed.set(null);
    const uses = await firstValueFrom(this.api.impact(row.id).pipe(catchError(() => of(null))));
    const sure = await this.dialog.confirm({
      title: this.lang.translate('queryPages.deleteAsk', { name: this.name(row) }),
      message: !uses ? this.lang.translate('viewPages.usesUnknown')
        : uses.dashboards + uses.sidebar_items > 0
          ? this.lang.translate('viewPages.usedText', { dashboards: this.format.number(uses.dashboards), menu: this.format.number(uses.sidebar_items) })
          : this.lang.translate('viewPages.deleteText'),
      confirmText: this.lang.translate('queryPages.delete'),
      variant: 'danger',
    });
    if (!sure) return;
    this.api.delete(row.id).subscribe({
      next: () => this.views.update(all => all?.filter(one => one.id !== row.id) ?? null),
      error: (e: ApiError) => this.failed.set(this.lang.errorText(e)),
    });
  }
}
