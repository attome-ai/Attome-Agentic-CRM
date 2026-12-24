import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { type ApiError, LangService, TranslatePipe, UnsavedWork } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { ChangesetContextService } from '@attome/xrm/core/admin/data';
import { isLockedLayer } from '@attome/xrm/core/generic/components';
import { QueryAdminService, type QueryDetail, type QueryExecResponse, QueryService } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { type ResultColumn, ResultTableComponent } from '@attome/xrm/core/query/parts';

/**
 * A query written in SQL: its name, the statement, who may run it, and its
 * first rows. One that came with an app is only read here; a copy of it
 * (`?copy=`) can be changed.
 */
@Component({
  selector: 'xrm-query-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, ResultTableComponent, RouterLink, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="heading()" [crumb]="'queryPages.title' | translate" crumbLink="/xrm/admin/queries">
        @if (locked()) {
          <a class="btn-primary" routerLink="/xrm/admin/queries/new" [queryParams]="{ copy: id() }">{{ 'queryPages.copy' | translate }}</a>
        } @else if (!loading() && !loadError()) {
          <button type="submit" form="query-editor" class="btn-primary" data-testid="query-save" [disabled]="saving()">{{ 'queryPages.save' | translate }}</button>
        }
      </base-page-header>

      @if (loadError(); as message) {
        <base-message kind="error" [text]="message" (retry)="read()" />
      } @else if (loading()) {
        <base-message kind="loading" [rows]="5" />
      } @else {
        @if (locked()) { <p class="notice" data-tone="info"><i class="las la-info-circle" aria-hidden="true"></i>{{ 'queryPages.locked' | translate }}</p> }
        @if (problem(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
        @if (saved()) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ 'queryPages.saved' | translate }}</p> }

        <form id="query-editor" class="card" (submit)="$event.preventDefault(); save()" (input)="touch()">
          <fieldset class="field-stack bare" [disabled]="locked()">
            <label class="field"><span>{{ 'queryPages.name' | translate }}</span>
              <input type="text" required dir="auto" autocomplete="off" data-testid="query-name" [value]="name()" (input)="name.set($any($event.target).value)" />
            </label>
            <label class="field"><span>{{ 'queryPages.sql' | translate }}</span>
              <textarea class="mono-input" rows="12" dir="ltr" required spellcheck="false" data-testid="query-sql" [value]="sql()" (input)="sql.set($any($event.target).value)"></textarea>
              <span class="hint">{{ 'queryPages.sqlHint' | translate }}</span>
            </label>
            <label class="field"><span>{{ 'queryPages.right' | translate }}</span>
              <input type="text" class="mono-input" dir="ltr" autocomplete="off" spellcheck="false" [value]="right()" (input)="right.set($any($event.target).value)" />
              <span class="hint">{{ 'queryPages.rightHint' | translate: { example: 'invoice.read' } }}</span>
            </label>
            <label class="checkbox-row"><input type="checkbox" role="switch" [checked]="long()" (change)="long.set($any($event.target).checked)" />
              <span>{{ 'queryPages.long' | translate }}<span class="hint">{{ 'queryPages.longHint' | translate }}</span></span></label>
          </fieldset>
        </form>

        @if (!isNew()) {
          <section class="card field-stack">
            <div class="section-header"><h2>{{ 'queryPages.try' | translate }}</h2><span class="muted">{{ 'queryPages.tryHint' | translate }}</span>
              <button type="button" class="btn btn-sm" data-testid="query-try" [disabled]="testing()" (click)="runTest()">{{ 'queryPages.try' | translate }}</button></div>
            @if (testError(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
            @if (answer(); as given) {
              <xrm-result-table [columns]="columns()" [rows]="given.data.records" [label]="'queryPages.try' | translate" [emptyHeading]="'queryPages.noRows' | translate" testId="query-rows" />
            }
          </section>
        }
      }
    </section>
  `,
})
export class QueryEditorComponent {
  private readonly lang = inject(LangService);
  private readonly api = inject(QueryAdminService);
  private readonly queries = inject(QueryService);
  private readonly router = inject(Router);
  private readonly names = inject(EntityNames);
  private readonly changesets = inject(ChangesetContextService);

  /** The query's id, or `new`. */
  readonly id = input.required<string>();
  /** A new query starts as a copy of this one. */
  readonly copy = input<string>();
  readonly isNew = computed(() => !this.id() || this.id() === 'new');

  readonly loading = signal(true);
  readonly loadError = signal<string | null>(null);
  readonly saving = signal(false);
  readonly saved = signal(false);
  readonly problem = signal<string | null>(null);
  readonly testing = signal(false);
  readonly testError = signal<string | null>(null);
  readonly answer = signal<QueryExecResponse | null>(null);

  readonly query = signal<QueryDetail | null>(null);
  readonly name = signal('');
  readonly sql = signal('');
  readonly right = signal('');
  readonly long = signal(false);
  private readonly changed = signal(false);

  readonly locked = computed(() => !this.isNew() && isLockedLayer(this.changesets, this.query()?.owner_layer));
  readonly heading = computed(() => {
    const query = this.query();
    return !this.isNew() && query ? this.names.shipped(query.name, query.entity_logical_name) : this.lang.translate('queryPages.newTitle');
  });
  readonly columns = computed<ResultColumn[]>(() => (this.answer()?.data.columns ?? []).map(column => ({
    name: column.name, label: column.display_name || column.name,
    shape: { name: column.name, type: column.data_type, target: column.lookup_target_entity },
  })));

  constructor() {
    inject(UnsavedWork).watch(() => this.changed());
    effect(() => {
      this.id();
      this.copy();
      untracked(() => this.read());
    });
  }

  read(): void {
    const from = this.isNew() ? this.copy() : this.id();
    this.loadError.set(null);
    this.problem.set(null);
    this.answer.set(null);
    if (this.query()?.id === from && !this.isNew()) return;
    if (!from) { this.loading.set(false); return; }
    this.loading.set(true);
    this.api.getQuery(from).subscribe({
      next: query => {
        // One that was made by choosing has no SQL; it is changed where it was made.
        if (query.query_spec && !query.sql_query.trim()) {
          void this.router.navigate(['/xrm/admin/queries/builder'], { queryParams: this.isNew() ? { copy: from } : { id: from }, replaceUrl: true });
          return;
        }
        this.take(query);
        this.loading.set(false);
      },
      error: (e: ApiError) => { this.loadError.set(this.lang.errorText(e)); this.loading.set(false); },
    });
  }

  private take(query: QueryDetail): void {
    const name = this.names.shipped(query.name, query.entity_logical_name);
    this.query.set(query);
    this.name.set(this.isNew() ? this.lang.translate('queryPages.copyOf', { name }) : query.name);
    this.sql.set(query.sql_query);
    this.right.set(query.required_privilege ?? '');
    this.long.set(query.is_report);
    this.changed.set(false);
  }

  touch(): void {
    this.changed.set(true);
    this.saved.set(false);
  }

  save(): void {
    const sql = this.sql().trim();
    if (this.saving() || this.locked()) return;
    if (!sql) { this.problem.set(this.lang.translate('queryPages.needSql')); return; }
    this.problem.set(null);
    this.saving.set(true);
    const isNew = this.isNew();
    const body = {
      name: this.name().trim() || undefined, sql_query: sql, required_privilege: this.right().trim() || undefined, is_report: this.long(),
      ...(isNew && this.query()?.entity_logical_name ? { entity_logical_name: this.query()!.entity_logical_name! } : {}),
    };
    (isNew ? this.api.createQuery(body) : this.api.updateQuery(this.id(), body)).subscribe({
      next: query => {
        this.saving.set(false);
        this.saved.set(true);
        this.query.set(query);
        this.name.set(query.name);
        this.changed.set(false);
        if (isNew) void this.router.navigate(['/xrm/admin/queries', query.id], { replaceUrl: true });
      },
      error: (e: ApiError) => { this.saving.set(false); this.problem.set(this.lang.errorText(e)); },
    });
  }

  runTest(): void {
    this.testing.set(true);
    this.testError.set(null);
    this.queries.execute({ query_id: this.id(), page: 1, page_size: 10, include_total: true }).subscribe({
      next: answer => { this.answer.set(answer); this.testing.set(false); },
      error: (e: ApiError) => { this.testError.set(this.lang.errorText(e)); this.testing.set(false); },
    });
  }
}
