import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, LocalNumberPipe, SdkService, TranslatePipe, absentAs } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { entityFormRoute, entityListRoute } from '@attome/xrm/core/entity/data';
import { writeConditions } from '@attome/xrm/core/entity/shared';
import { QueryService, answerTo } from '@attome/xrm/core/query/data';
import { Observable, catchError, firstValueFrom, forkJoin, map, of } from 'rxjs';

/** A query filter: `in` takes a list, the rest one value. */
export interface Customer360Filter {
  field: string;
  op: 'eq' | 'in';
  value: string | string[];
}

/** One section of the 360 view: the records of `entity` linked to the customer. */
export interface Customer360Section {
  key: string;
  entity: string;
  /** The column naming the customer (a lookup), or the polymorphic pair for activities. */
  filters: Customer360Filter[];
  /** The column shown for each row. */
  labelField: string;
}

/**
 * The sections for a customer, open work first. Each names records that
 * point at the customer through a lookup (or, for activities, the
 * entity/record pair) and are still open. Pure.
 */
export function sectionsFor(entity: string, id: string): Customer360Section[] {
  const openTasks: Customer360Section = {
    key: 'tasks', entity: 'activity', labelField: 'subject',
    filters: [
      { field: 'entity_name', op: 'eq', value: entity },
      { field: 'record_id', op: 'eq', value: id },
      { field: 'status', op: 'eq', value: 'open' },
    ],
  };
  if (entity === 'contact') {
    return [
      openTasks,
      {
        key: 'assets', entity: 'asset', labelField: 'name',
        filters: [{ field: 'contact_ref', op: 'eq', value: id }],
      },
    ];
  }
  return [
    {
      key: 'deals', entity: 'opportunity', labelField: 'name',
      filters: [
        { field: 'account_ref', op: 'eq', value: id },
        { field: 'stage', op: 'in', value: ['prospecting', 'qualification', 'proposal', 'negotiation'] },
      ],
    },
    openTasks,
    {
      key: 'invoices', entity: 'invoice', labelField: 'invoice_number',
      filters: [
        { field: 'account_ref', op: 'eq', value: id },
        { field: 'payment_status', op: 'in', value: ['open', 'partly_paid', 'overdue'] },
      ],
    },
    {
      key: 'entitlements', entity: 'entitlement', labelField: 'name',
      filters: [
        { field: 'account_ref', op: 'eq', value: id },
        { field: 'status', op: 'eq', value: 'active' },
      ],
    },
    {
      key: 'assets', entity: 'asset', labelField: 'name',
      filters: [
        { field: 'account_ref', op: 'eq', value: id },
        { field: 'lifecycle_status', op: 'in', value: ['ordered', 'in_service', 'under_maintenance'] },
      ],
    },
    {
      key: 'contacts', entity: 'contact', labelField: 'full_name',
      filters: [{ field: 'account_ref', op: 'eq', value: id }],
    },
  ];
}

/** A section with something in it. */
interface Found extends Customer360Section {
  total: number;
  rows: { id: string; label: string }[];
  /** The list of all of them. */
  list: { route: string[]; filters: string };
}

/** Rows a section shows. */
export const SECTION_ROWS = 5;

/**
 * G15-T1: what goes on with a customer, on a card beside the account or the
 * contact: how many open deals, open tasks, unpaid invoices, active
 * entitlements, assets and people, the first few of each on opening it, and an
 * AI summary on request. Each is read through the same permission-checked
 * query every list uses; what this deployment lacks, what the reader may not
 * see and what is empty is left out.
 */
@Component({
  selector: 'xrm-customer-360',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LocalNumberPipe, MessageComponent, RouterLink, TranslatePipe],
  template: `
    <section class="card" data-testid="customer-360">
      <div class="section-header">
        <h2>{{ 'customer360.title' | translate }}</h2>
        <button type="button" class="btn-text" [disabled]="summarising()" (click)="summarise()">
          <i [class]="summarising() ? 'las la-circle-notch spin' : 'las la-magic'" aria-hidden="true"></i>{{ (summarising() ? 'customer360.summarising' : 'customer360.summarise') | translate }}
        </button>
      </div>
      @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
      @if (summary(); as text) { <p class="summary" dir="auto" role="status" data-summary>{{ text }}</p> }
      @if (found.value(); as parts) {
        @for (part of parts; track part.key) {
          <details [attr.data-section]="part.key">
            <summary>{{ 'customer360.sections.' + part.key | translate }}<span class="count">{{ part.total | localNumber }}</span></summary>
            <ul>
              @for (row of part.rows; track row.id) {
                <li><a [routerLink]="formOf(part.entity)" [queryParams]="{ id: row.id }" dir="auto">{{ row.label || ('names.unnamed' | translate) }}</a></li>
              }
              @if (part.total > part.rows.length) {
                <li><a [routerLink]="part.list.route" [queryParams]="{ filters: part.list.filters }">{{ 'customer360.all' | translate: { count: part.total } }}</a></li>
              }
            </ul>
          </details>
        } @empty { <p class="muted">{{ 'customer360.none' | translate }}</p> }
      } @else if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="again()" />
      } @else { <base-message kind="loading" [rows]="3" /> }
      @if (page.value(); as id) {
        <a class="btn-text" data-record-page [routerLink]="['/xrm/pages', id]" [queryParams]="{ entity: entity(), record: recordId() }">{{ 'customer360.openPage' | translate }}</a>
      }
    </section>
  `,
  styles: `
    :host { display: contents; }
    details { padding-block: .5rem; border-block-start: 1px solid var(--color-line); }
    summary { font-weight: 400; }
    .count { float: inline-end; }
    ul { display: grid; gap: .375rem; margin: .5rem 0 .25rem; padding: 0; padding-inline-start: 1.125rem; list-style: none; }
    p { margin: 0; }
    .summary { margin-block-end: .75rem; white-space: pre-wrap; }
  `,
})
export class Customer360Component {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly queries = inject(QueryService);

  /** `account` or `contact`. */
  readonly entity = input.required<string>();
  /** The customer's id. */
  readonly recordId = input.required<string>();
  /** The record's version: another one means that something changed. */
  readonly version = input<number | null>(null);

  private readonly turn = signal(0);
  private readonly asked = computed(() => ({ entity: this.entity(), id: this.recordId(), version: this.version(), turn: this.turn() }));
  protected readonly found = answerTo(this.asked, ({ entity, id }) =>
    forkJoin(sectionsFor(entity, id).map(section => this.read(section))).pipe(map(parts => parts.filter(part => part !== null))));
  /** D1-T2: the entity's record page, when it has one. */
  protected readonly page = answerTo(this.entity, entity =>
    this.sdk.get<{ id: string }>(`/api/v1/model/entities/${encodeURIComponent(entity)}/record-page`).pipe(map(({ id }) => id), catchError(() => of(''))));

  /** What the AI said about this customer; the card starts again without it when it moves to another one. */
  protected readonly summary = linkedSignal<string, string | null>({ source: this.recordId, computation: () => null });
  protected readonly summarising = linkedSignal<string, boolean>({ source: this.recordId, computation: () => false });
  protected readonly error = linkedSignal<string, string | null>({ source: this.recordId, computation: () => null });

  protected readonly formOf = entityFormRoute;
  protected again(): void { this.turn.update(turn => turn + 1); }

  private read(section: Customer360Section): Observable<Found | null> {
    const { entity, filters, labelField } = section;
    return this.queries.execute({
      entity, filters, page: 1, page_size: SECTION_ROWS, search: '', order_by: '', order_dir: 'desc', include_total: true,
    }).pipe(
      map(({ data }) => {
        const rows = data.records.map(row => ({ id: String(row['id'] ?? ''), label: String(row[labelField] ?? '') }));
        const list = { route: entityListRoute(entity), filters: writeConditions(filters.map(saved => ({ field: saved.field, saved }))) };
        return rows.length ? { ...section, rows, list, total: Math.max(Number(data.total ?? 0), rows.length) } : null;
      }),
      absentAs(null),
    );
  }

  /** The AI summary of the customer (`record.summarize`), on request. */
  protected async summarise(): Promise<void> {
    const asked = this.recordId();
    let [text, problem]: (string | null)[] = [null, null];
    this.summarising.set(true);
    this.error.set(null);
    try {
      const said = await firstValueFrom(this.sdk.post<{ status: string; result?: { summary?: string } }>(
        '/api/v1/actions/record.summarize/invoke', { body: { args: { entity: this.entity(), record_id: asked } } }));
      text = (said.status === 'completed' && said.result?.summary) || null;
      if (!text) problem = this.lang.translate('customer360.noSummary');
    } catch (error) {
      problem = this.lang.errorText(error as ApiError);
    }
    // The answer came too late: the card shows another customer now.
    if (asked !== this.recordId()) return;
    this.summary.set(text);
    this.error.set(problem);
    this.summarising.set(false);
  }
}
