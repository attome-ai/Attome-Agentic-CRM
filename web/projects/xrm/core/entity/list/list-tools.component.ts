import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input, model, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ScreenService, TranslatePipe } from '@attome/base';
import { MenuComponent } from '@attome/base/ui';
import { MenuService } from '@attome/xrm/core/admin/data';
import { entityListRoute } from '@attome/xrm/core/entity/data';
import { actionAllowed } from '@attome/xrm/core/entity/kit';
import { writeConditions } from '@attome/xrm/core/entity/shared';
import { ExportFormat, ListExport } from './list-export';
import type { ListQuery } from './list-query';

/** "More": what a list can do besides showing its records. */
@Component({
  selector: 'xrm-list-tools',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MenuComponent, RouterLink, TranslatePipe],
  providers: [ListExport],
  template: `
    <base-menu testId="list-tools" [icon]="files.busy() ? 'las la-circle-notch spin' : 'las la-ellipsis-h'" [iconOnly]="embedded() || short()"
               [buttonClass]="embedded() ? 'icon-btn' : short() ? 'btn icon-btn' : 'btn'" [label]="'recordList.more' | translate">
      <button type="button" role="menuitem" data-testid="list-refresh" (click)="query().again()">
        <i class="las la-sync" aria-hidden="true"></i>{{ 'recordList.refresh' | translate }}
      </button>
      @if (!phone() && isTable() && can('update')) {
        <button type="button" role="menuitem" data-testid="grid-edit-toggle" [disabled]="editing()" (click)="editing.set(true)">
          <i class="las la-pen" aria-hidden="true"></i>{{ 'recordList.grid.start' | translate }}
        </button>
      }
      @if (embedded()) {
        <a role="menuitem" data-testid="list-whole" [routerLink]="whole()" [queryParams]="narrowed()">
          <i class="las la-list" aria-hidden="true"></i>{{ 'recordList.whole' | translate }}
        </a>
      }
      @if (files.offered(query()) && can('export')) {
        <p class="menu-title">{{ 'recordList.export.title' | translate }}</p>
        @for (format of formats(); track format) {
          <button type="button" role="menuitem" [attr.data-export]="format" [disabled]="files.busy()" (click)="files.run(query(), format, translated())">
            <i class="las la-download" aria-hidden="true"></i>{{ 'recordList.export.' + format | translate }}
          </button>
        }
        @if (!embedded()) {
          <button type="button" role="menuitemcheckbox" data-keep-open data-testid="export-labels" [attr.aria-checked]="translated()" (click)="translated.set(!translated())">
            <i class="las la-tag" aria-hidden="true"></i>{{ 'recordList.export.headings' | translate }}
          </button>
        }
      }
      @if (!embedded()) {
        <div role="separator"></div>
        @if (can('create') && menu.offers(imports)) {
          <a role="menuitem" data-import-link [routerLink]="imports" [queryParams]="{ type: query().entity() }">
            <i class="las la-upload" aria-hidden="true"></i>{{ 'recordList.import' | translate }}
          </a>
        }
        <a role="menuitem" data-bin-link [routerLink]="['/xrm/bin', query().entity()]">
          <i class="las la-trash" aria-hidden="true"></i>{{ 'recycleBin.title' | translate }}
        </a>
      }
    </base-menu>
  `,
  styles: ':host { display: contents; }',
})
export class ListToolsComponent {
  protected readonly files = inject(ListExport);
  protected readonly phone = inject(ScreenService).phone;
  protected readonly menu = inject(MenuService);

  readonly query = input.required<ListQuery>();
  /** The list stands inside a record: fewer things, and a way to the whole page. */
  readonly embedded = input(false, { transform: booleanAttribute });
  /** There is no room for its word. */
  readonly short = input(false, { transform: booleanAttribute });
  readonly editing = model(false);

  /** Whether the headings of a file are in the reader's language; else they are the fields' names, for another program. */
  protected readonly translated = signal(true);
  protected readonly formats = computed<readonly ExportFormat[]>(() => (this.embedded() ? ['xlsx'] : ['xlsx', 'csv', 'parquet']));
  /** Where records are brought in from a file; the menu offers it to those who may. */
  protected readonly imports = '/xrm/admin/migration';
  protected readonly isTable = computed(() => this.query().kind() === 'list' && !this.query().asked().split);

  protected readonly whole = computed(() => entityListRoute(this.query().entity()));
  /** The same records on their own page, which starts with its usual view. */
  protected readonly narrowed = computed(() => ({
    filters: writeConditions(this.query().fixed().map(saved => ({ field: saved.field, saved }))),
  }));

  protected can(action: string): boolean { return actionAllowed(this.query().schema()?.allowed_actions, action); }
}
