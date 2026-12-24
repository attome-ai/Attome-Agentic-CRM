import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { type ApiError, LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, MenuComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { EntityService } from '@attome/xrm/core/entity/data';
import { AppMissingComponent } from '@attome/xrm/core/generic/components';
import { answerTo } from '@attome/xrm/core/query/data';

import { DESIGNS, DESIGN_LIST } from './email-designer.component';
import { type EmailBlock, type EmailLanguage, isReady, readDesign } from './email-design';
import { EmailPictureComponent } from './email-picture.component';
import { STARTERS, starterBlocks } from './email-starters';

/** One email in the list. */
interface DesignRow {
  id: string;
  name: string;
  subject: string;
  language: EmailLanguage;
  /** Whether it could be sent as it is. */
  ready: boolean;
  changed_at: string;
}

/** The most emails listed at once: those that changed last. */
const MOST = 200;

/**
 * E2-T1: the emails that campaigns and journeys send, at
 * `/xrm/marketing/email-designer`: which of them are ready to go out, and
 * ready designs to begin a new one with.
 */
@Component({
  selector: 'xrm-email-design-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AppMissingComponent, DataTableComponent, EmailPictureComponent, MenuComponent, PageHeaderComponent, RouterLink, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'emailDesigner.title' | translate" [lead]="'emailDesigner.lead' | translate">
        @if (may('create') && !missing()) {
          <base-menu [label]="'emailDesigner.new' | translate" icon="las la-plus" buttonClass="btn btn-primary" testId="new-email">
            @for (start of starts(); track start.key) {
              <a role="menuitem" [routerLink]="[list, 'new']" [queryParams]="start.query" [attr.data-from]="start.key">{{ start.name }}</a>
            }
          </base-menu>
        }
      </base-page-header>

      @if (problem(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }

      @if (missing()) { <xrm-app-missing /> }
      @else if (rows()?.length === 0 && may('create')) {
        <h2>{{ 'emailDesigner.startWith' | translate }}</h2>
        <ul class="card-grid" data-testid="email-starters">
          @for (start of starts(); track start.key) {
            <li class="card">
              <xrm-email-picture [blocks]="start.blocks" />
              <h3><a [routerLink]="[list, 'new']" [queryParams]="start.query" [attr.data-start]="start.key">{{ start.name }}</a></h3>
              <p class="muted">{{ start.note }}</p>
            </li>
          }
        </ul>
      } @else {
        <base-data-table [columns]="columns()" [rows]="rows()" [error]="error()" [label]="'emailDesigner.title' | translate" testId="email-designs"
                         [emptyHeading]="'emailDesigner.none' | translate" (retry)="load()">
          <ng-template [baseRowActions]="rows()" let-row>
            <base-menu [label]="'ui.actions' | translate" icon="las la-ellipsis-h" iconOnly buttonClass="icon-btn">
              <a role="menuitem" [routerLink]="[list, row.id]"><i class="las la-pen" aria-hidden="true"></i>{{ 'emailDesigner.open' | translate }}</a>
              @if (may('create')) { <a role="menuitem" [routerLink]="[list, 'new']" [queryParams]="{ copy: row.id }"><i class="las la-copy" aria-hidden="true"></i>{{ 'emailDesigner.copy' | translate }}</a> }
              @if (may('delete')) { <button type="button" role="menuitem" class="danger" data-testid="delete-email" (click)="remove(row)"><i class="las la-trash" aria-hidden="true"></i>{{ 'emailDesigner.remove' | translate }}</button> }
            </base-menu>
          </ng-template>
        </base-data-table>
        @if (more()) { <p class="muted">{{ 'emailDesigner.newest' | translate }} <a [routerLink]="['/xrm/entity', type, 'list']">{{ 'emailDesigner.everyOne' | translate }}</a></p> }
      }
    </section>
  `,
  styles: `
    .card { position: relative; display: grid; align-content: start; gap: .5rem; }
    .card:hover, .card:focus-within { border-color: var(--color-accent); }
    h2, h3, p { margin: 0; }
    h3 > a { color: inherit; }
    /* The whole card leads there. */
    h3 > a::after { content: ''; position: absolute; inset: 0; border-radius: inherit; }
  `,
})
export class EmailDesignListComponent {
  private readonly records = inject(EntityService);
  private readonly lang = inject(LangService);
  private readonly dialog = inject(DialogService);

  protected readonly list = DESIGN_LIST;
  protected readonly type = DESIGNS;
  readonly rows = signal<readonly DesignRow[] | null>(null);
  protected readonly more = signal(false);
  readonly error = signal<string | null>(null);
  protected readonly problem = signal<string | null>(null);
  readonly missing = signal(false);

  private readonly schema = answerTo(() => DESIGNS, type => this.records.getSchema(type));
  /** Whether this person may do it; the menu offers nothing the server would refuse. */
  protected may(action: string): boolean { return this.schema.value()?.allowed_actions?.includes(action) ?? false; }

  /** An empty email, and the ready designs. */
  protected readonly starts = computed(() => ['blank', ...STARTERS].map(key => {
    const starter = STARTERS.find(one => one === key);
    return {
      key, query: starter ? { from: starter } : {}, blocks: starter ? starterBlocks(starter, word => word) : [] as EmailBlock[],
      name: this.lang.translate(`emailDesigner.starters.${key}.name`), note: this.lang.translate(`emailDesigner.starters.${key}.note`),
    };
  }));

  readonly columns = computed<DataColumn<DesignRow>[]>(() => {
    const say = (key: string): string => this.lang.translate(`emailDesigner.${key}`);
    return [
      { key: 'name', label: say('name'), link: row => [DESIGN_LIST, row.id] },
      { key: 'subject', label: say('subject') },
      { key: 'language', label: say('language'), choose: say('allLanguages'), value: row => say(`languages.${row.language}`) },
      { key: 'ready', label: say('state'), kind: 'status', value: row => (row.ready ? 'ready' : 'draft') },
      { key: 'changed_at', label: say('changedAt'), kind: 'ago', wideOnly: true },
    ];
  });

  constructor() { this.load(); }

  load(): void {
    this.error.set(null);
    this.records.list(DESIGNS, { limit: MOST, sorts: [{ field: 'modified_at', dir: 'desc' }] }).subscribe({
      next: ({ data, meta }) => {
        this.more.set(meta.total > data.length);
        this.rows.set(data.map(({ id, data: record, updated_at }) => {
          const design = readDesign(record['design']);
          const row = { name: String(record['name'] ?? ''), subject: String(record['subject'] ?? ''), language: record['locale'] === 'ar' ? 'ar' as const : 'en' as const };
          return { ...row, id, changed_at: updated_at, ready: !!design && isReady({ ...row, design }) };
        }));
      },
      error: (e: ApiError) => (e.status === 404 ? this.missing.set(true) : this.error.set(this.lang.errorText(e))),
    });
  }

  protected async remove({ id, name }: DesignRow): Promise<void> {
    const sure = await this.dialog.confirm({
      title: this.lang.translate('emailDesigner.removeTitle'), message: this.lang.translate('emailDesigner.removeText', { name }),
      confirmText: this.lang.translate('emailDesigner.remove'), variant: 'danger',
    });
    if (!sure) return;
    this.problem.set(null);
    this.records.delete(DESIGNS, id).subscribe({
      next: () => this.rows.update(rows => rows?.filter(row => row.id !== id) ?? null),
      error: (e: ApiError) => this.problem.set(this.lang.errorText(e)),
    });
  }
}
