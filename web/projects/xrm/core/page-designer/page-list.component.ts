import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { type ApiError, LangService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MenuComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { layerName } from '@attome/xrm/core/generic/components';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { ModelService, type ObjectSummary, titleOf } from '@attome/xrm/model';

import { isOnPortal } from './page-doc';

/** What a new page can be for. */
const USES = ['custom', 'record', 'portal'] as const;

/** T2-T3: the pages made in the designer, at `/xrm/admin/pages`: what each is, which records it is about, and whether people see it. */
@Component({
  selector: 'xrm-page-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MenuComponent, PageHeaderComponent, RouterLink, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'pageDesigner.list.title' | translate" [lead]="'pageDesigner.list.lead' | translate">
        <base-menu [label]="'pageDesigner.newPage' | translate" icon="las la-plus" buttonClass="btn btn-primary" testId="new-page">
          @for (use of uses; track use) {
            <a role="menuitem" routerLink="/xrm/admin/pages/new/design" [queryParams]="{ use }" [attr.data-use]="use">{{ 'pageDesigner.is.' + use | translate }}</a>
          }
        </base-menu>
      </base-page-header>

      <base-data-table [columns]="columns()" [rows]="pages()" [error]="error()" sort="name" [label]="'pageDesigner.list.title' | translate" testId="pages"
                       [emptyHeading]="'pageDesigner.list.none' | translate" [emptyText]="'pageDesigner.list.noneText' | translate" (retry)="load()">
        <ng-template [baseRowActions]="pages()" let-row>
          <base-menu [label]="'ui.actions' | translate" icon="las la-ellipsis-h" iconOnly buttonClass="icon-btn">
            <a role="menuitem" [routerLink]="['/xrm/admin/pages', row.id, 'design']"><i class="las la-pen" aria-hidden="true"></i>{{ 'queryPages.open' | translate }}</a>
            @if (opens(row)) { <a role="menuitem" [routerLink]="['/xrm/pages', row.id]"><i class="las la-eye" aria-hidden="true"></i>{{ 'pageDesigner.openPage' | translate }}</a> }
            <a role="menuitem" routerLink="/xrm/model/explorer" [queryParams]="{ kind: 'page', id: row.id }"><i class="las la-history" aria-hidden="true"></i>{{ 'pageDesigner.history' | translate }}</a>
          </base-menu>
        </ng-template>
      </base-data-table>
    </section>
  `,
})
export class PageListComponent {
  private readonly model = inject(ModelService);
  private readonly lang = inject(LangService);
  private readonly names = inject(EntityNames);

  protected readonly uses = USES;
  readonly pages = signal<ObjectSummary[] | null>(null);
  readonly error = signal<string | null>(null);

  readonly columns = computed<DataColumn<ObjectSummary>[]>(() => [
    { key: 'name', label: this.lang.translate('pageDesigner.list.page'), value: row => this.names.shipped(titleOf(row, this.lang.current())), link: row => ['/xrm/admin/pages', row.id, 'design'] },
    { key: 'page_type', label: this.lang.translate('pageDesigner.usedAs'), choose: this.lang.translate('pageDesigner.list.allKinds'),
      value: row => this.lang.translate(`pageDesigner.is.${row.page_type ?? 'custom'}`) },
    { key: 'entity', label: this.lang.translate('pageDesigner.recordType'), choose: this.lang.translate('queryPages.allTypes'), value: row => (row.entity ? this.names.label(row.entity) : '') },
    { key: 'published', label: this.lang.translate('pageDesigner.list.state'), kind: 'status', value: row => (row.published ? 'published' : 'draft'),
      note: row => (row.published && row.state === 'draft' ? this.lang.translate('pageDesigner.list.waits') : '') },
    { key: 'owner_layer', label: this.lang.translate('queryPages.layer'), choose: this.lang.translate('queryPages.allLayers'), value: row => layerName(this.lang, row.owner_layer), wideOnly: true },
    { key: 'changed_at', label: this.lang.translate('pageDesigner.list.changed'), kind: 'ago', wideOnly: true },
  ]);

  constructor() { this.load(); }

  load(): void {
    this.error.set(null);
    this.model.all('page').subscribe({
      next: pages => this.pages.set(pages),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  /** Whether its address alone opens it: a record's page needs a record, and a web portal has addresses of its own. */
  protected opens(page: ObjectSummary): boolean { return !!page.published && page.page_type !== 'record' && !isOnPortal(page); }
}
