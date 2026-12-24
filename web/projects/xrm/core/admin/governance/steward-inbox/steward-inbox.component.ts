import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LangService, LocalFormat, type Page, SdkService, TranslatePipe } from '@attome/base';
import { AddressPipe, CellDirective, type DataColumn, DataTableComponent, DueDayComponent, MenuComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { MenuService } from '@attome/xrm/core/admin/data';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';

import type { ProblemState } from '../data-quality/data-quality.service';
import { ProblemMenuComponent } from '../data-quality/problem-menu.component';

const SOURCES = ['duplicate', 'quality_issue', 'access_request', 'legal_hold'] as const;
type Source = (typeof SOURCES)[number];
const PAGE = 50;

/** One thing that waits for a steward (`GET /api/v1/governance/inbox`). */
interface Waiting {
  source: Source;
  id: string;
  entity: string;
  /** The record it is about; none for a hold on all of them, or for access to the data itself. */
  record_id: string | null;
  related_id: string | null;
  /** How alike two records are (0 to 1), what a problem is, why somebody wants access, or the matter a hold belongs to. */
  detail: string;
  /** The field that has the problem, or that access is asked for. */
  field: string | null;
  since: string;
  /** Nobody has to do anything about a hold. */
  due_at: string | null;
  link: string;
}

/** What waits for whoever looks after a data domain, the most urgent first (docs/data-governance.md). */
@Component({
  selector: 'xrm-steward-inbox',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AddressPipe, CellDirective, DataTableComponent, DueDayComponent, MenuComponent, PageHeaderComponent, ProblemMenuComponent, RecordNameComponent, RouterLink, RowActionsDirective, TranslatePipe,
  ],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'governanceInbox.title' | translate" [lead]="'governanceInbox.lead' | translate" />
      @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      <base-data-table testId="steward-inbox" [columns]="columns()" [rows]="found.value()?.items" [error]="found.error()" (retry)="reload()"
                       [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="size" (turned)="page.set($event)"
                       [label]="'governanceInbox.title' | translate" [emptyHeading]="(chosen() ? 'governanceInbox.noneOfThese' : 'governanceInbox.none') | translate"
                       [emptyText]="chosen() ? '' : ('governanceInbox.noneText' | translate)">
        <select tableFilter data-source [attr.aria-label]="'governanceInbox.kind' | translate" (change)="narrow($any($event.target).value)">
          <option value="" [selected]="!chosen()">{{ 'governanceInbox.everyKind' | translate }}</option>
          @for (one of sources; track one) { <option [value]="one" [selected]="one === chosen()">{{ 'governanceInbox.source.' + one | translate }}</option> }
        </select>
        <ng-template [baseCell]="found.value()?.items" column="record_id" let-row>
          <span class="cell-body">
            @if (row.record_id) { <xrm-record-name [entity]="row.entity" [id]="row.record_id" link /> }
            @else if (row.source === 'access_request') { <span>{{ row.field ? fields.of(row.entity, row.field) : types.label(row.entity) }}</span> }
            @else { <span>{{ 'governanceInbox.everyRecord' | translate }}</span> }
            @if (row.source !== 'access_request' || row.field) { <span class="cell-muted">{{ types.label(row.entity) }}</span> }
          </span>
        </ng-template>
        <ng-template [baseCell]="found.value()?.items" column="detail" let-row>
          <span dir="auto">{{ inWords(row) }}</span>@if (row.related_id) { &ngsp;<xrm-record-name [entity]="row.entity" [id]="row.related_id" link /> }
        </ng-template>
        <ng-template [baseCell]="found.value()?.items" column="due_at" let-row><base-due-day [at]="row.due_at" /></ng-template>
        <ng-template [baseRowActions]="found.value()?.items" let-row>
          @let page = pageOf(row);
          @if (row.source === 'quality_issue') {
            <xrm-problem-menu [problem]="row.id" [what]="about(row)" (moved)="moved($event)" (refused)="refused($event)">
              @if (page) { <a role="menuitem" data-open [routerLink]="row.link | address">{{ 'governanceInbox.openIn' | translate: { page } }}</a> }
            </xrm-problem-menu>
          } @else if (row.source === 'access_request') {
            <a class="btn btn-sm" data-open [routerLink]="row.link | address">{{ 'governanceInbox.answer' | translate }}</a>
          } @else if (page) {
            <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" testId="inbox-menu" [label]="'ui.moreActions' | translate">
              <a role="menuitem" data-open [routerLink]="row.link | address">{{ 'governanceInbox.openIn' | translate: { page } }}</a>
            </base-menu>
          }
        </ng-template>
      </base-data-table>
    </section>
  `,
})
export class StewardInboxComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  protected readonly fields = inject(FieldNames);
  private readonly names = inject(RecordNames);
  private readonly menu = inject(MenuService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly types = inject(EntityNames);

  /** The only kind of work to show, from the address. */
  readonly source = input<string>();

  protected readonly sources = SOURCES;
  protected readonly size = PAGE;
  protected readonly chosen = computed(() => SOURCES.find(one => one === this.source()) ?? null);
  protected readonly page = linkedSignal({ source: this.chosen, computation: () => 1 });
  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ source: this.chosen(), page: this.page(), turn: this.turn() }), ({ source, page }) =>
    this.sdk.get<Page<Waiting>>('/api/v1/governance/inbox', { query: { ...(source && { source }), page, page_size: PAGE } }));
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<Waiting>[]>(() => {
    const say = (key: string) => this.lang.translate(`governanceInbox.${key}`);
    return [
      { key: 'source', label: say('kind'), value: row => say(`source.${row.source}`) },
      { key: 'record_id', label: say('record') },
      { key: 'detail', label: say('detail') },
      { key: 'since', label: say('since'), kind: 'day', wideOnly: true },
      { key: 'due_at', label: say('due') },
    ];
  });

  protected inWords({ source, entity, detail, field }: Waiting): string {
    if (source === 'duplicate') return this.lang.translate('governanceInbox.alike', { share: this.format.percent(Number(detail)) });
    return field && source !== 'access_request' ? this.lang.translate('dataQuality.problem.missing', { field: this.fields.of(entity, field) }) : detail;
  }

  /** "Email is empty (Acme)", over the question why it stays so. */
  protected about(row: Waiting): string {
    const [problem, record] = [this.inWords(row), this.names.record(row.entity, row.record_id)];
    return record ? this.lang.translate('dataQuality.problem.of', { problem, record }) : problem;
  }

  /** The name of the page that handles it, when this person may open that page. */
  protected pageOf({ link }: Waiting): string | null {
    const address = (route: string) => route.split('?')[0];
    return this.menu.pages().find(page => address(page.route) === address(link))?.name ?? null;
  }

  protected narrow(source: string): void {
    this.done.set(null);
    this.failed.set(null);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { source: source || null }, queryParamsHandling: 'merge' });
  }

  protected moved(state: ProblemState): void {
    this.failed.set(null);
    this.done.set(this.lang.translate(`dataQuality.moved.${state}`));
    this.reload();
  }

  protected refused(text: string): void {
    this.done.set(null);
    this.failed.set(text);
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }
}
