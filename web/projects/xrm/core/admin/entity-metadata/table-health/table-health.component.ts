import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import type { ApiComponents } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { humanise } from '@attome/xrm/core/admin/data';
import { EntityNamePipe } from '@attome/xrm/core/shipped-names';
import { Observable, catchError, forkJoin, map, of } from 'rxjs';

export type TableHealth = ApiComponents['schemas']['TableHealth'];
export type OrphanCount = ApiComponents['schemas']['OrphanCount'];
export type IndexAdvice = ApiComponents['schemas']['IndexAdvice'];
/** `admin::lookup_key::LookupKey` (read loosely until the API types carry it). */
export interface LookupKey {
  /** `none`, `not_valid` or `valid`. */
  state: string;
  keyed: boolean;
  target_entity: string;
  queued: boolean;
}

/** `admin::partition::PartitionStatus` (read loosely until the API types carry it). */
export interface PartitionStatus {
  entity: string;
  storage_mode: string;
  old_table_kept: boolean;
  run?: {
    id: string;
    status: string;
    rows_estimate?: number | null;
    rows_scanned: number;
    rows_written: number;
    error_message?: string | null;
  } | null;
}

/** A lookup field of the entity. */
export interface LookupField {
  id: string;
  logicalname: string;
  /** Its name to show. */
  label?: string;
}

/** A lookup's key, as the tab shows it. */
export interface LookupKeyRow {
  field: LookupField;
  key: LookupKey | null;
}

/** Whether a lookup can be keyed now: its delete rule allows a key and it has none, or one not yet checked. Pure. */
export function canKey(key: LookupKey | null): boolean {
  return !!key && key.keyed && !key.queued && key.state !== 'valid';
}

/** Whether a partitioning can be started: a standard table with no run under way. Pure. */
export function canPartition(status: PartitionStatus | null): boolean {
  if (!status || status.storage_mode !== 'standard' || status.old_table_kept) return false;
  const running = status.run && ['queued', 'claimed', 'running', 'paused'].includes(status.run.status);
  return !running;
}

/** The rows copied as a share of the estimate, 0 to 100. Pure. */
export function copiedPercent(status: PartitionStatus | null): number | null {
  const run = status?.run;
  if (!run?.rows_estimate) return null;
  return Math.min(100, Math.round((run.rows_written / run.rows_estimate) * 100));
}

/**
 * Y2-T15: the state of a record type's table: how large it is, which lookups
 * point at a record that is gone, which lookups the database itself guards,
 * the indexes slow queries ask for, and splitting it by month. Each part is
 * fetched by itself, so one that fails does not hide the others.
 */
@Component({
  selector: 'xrm-table-health',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EntityNamePipe, MessageComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <p class="muted">{{ 'tableHealth.hint' | translate }}</p>
    @if (notice(); as key) { <p class="notice" data-tone="good" role="status" data-testid="table-notice"><i class="las la-check-circle" aria-hidden="true"></i>{{ key | translate }}</p> }
    @if (actionError(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }

    @if (health(); as h) {
      <div class="figures">
        <div class="figure"><span class="figure-name">{{ 'tableHealth.rows' | translate }}</span><span class="figure-value" data-testid="rows">{{ format.number(h.live_rows) }}</span>
          @if (typeof h.growth_rows_7d === 'number') { <span class="figure-note">{{ 'tableHealth.growth' | translate: { n: format.number(h.growth_rows_7d) } }}</span> }</div>
        <div class="figure"><span class="figure-name">{{ 'tableHealth.size' | translate }}</span><span class="figure-value">{{ format.bytes(h.total_bytes) }}</span></div>
        <div class="figure"><span class="figure-name">{{ 'tableHealth.dead' | translate }}</span><span class="figure-value">{{ format.percent(h.dead_ratio, 1) }}</span>
          <span class="figure-note">{{ 'tableHealth.deadHint' | translate }}</span></div>
      </div>
      @if (h.lookups_without_index.length) {
        <p class="notice" data-tone="warning"><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'tableHealth.unindexedLookups' | translate: { fields: format.list(named(h.lookups_without_index)) } }}</p>
      }
    } @else if (errors()['health']; as message) {
      <base-message kind="error" [text]="message" (retry)="load(entityId(), lookups())" />
    } @else { <base-message kind="loading" [rows]="2" /> }

    <div class="card-grid" data-testid="table-health">
      <section class="card">
        <h2>{{ 'tableHealth.orphans' | translate }}</h2>
        <p class="muted">{{ 'tableHealth.orphansHint' | translate }}</p>
        @if (errors()['orphans']; as message) { <p class="muted">{{ message }}</p> }
        @if (mustCount()) {
          <div class="btn-row-inline"><button type="button" class="btn btn-sm" [disabled]="busy()" (click)="count()" data-count>{{ 'tableHealth.count' | translate }}</button></div>
        }
        <ul class="row-list" data-orphans>
          @for (o of orphans() ?? []; track o.attribute) {
            <li><span class="row-text">{{ nameOf(o.attribute) }}<span class="row-note">{{ o.target_entity | entityName }}</span></span>
              <span class="badge" [attr.data-tone]="o.orphans ? 'danger' : 'good'" data-orphan-count>{{ format.number(o.orphans) }}</span></li>
          } @empty { @if (orphans()) { <li class="muted">{{ 'tableHealth.noLookups' | translate }}</li> } }
        </ul>
      </section>

      <section class="card">
        <h2>{{ 'tableHealth.keys' | translate }}</h2>
        <p class="muted">{{ 'tableHealth.keysHint' | translate }}</p>
        <ul class="row-list">
          @for (row of keys(); track row.field.id) {
            <li><span class="row-text">{{ row.field.label || row.field.logicalname }}
                <span class="row-note">{{ (row.key ? (row.key.keyed ? 'tableHealth.keyState.' + row.key.state : 'tableHealth.keyNotKept') : 'tableHealth.keyUnknown') | translate }}</span></span>
              @if (canKey(row.key)) { <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="addKey(row.field)" data-add-key>{{ 'tableHealth.addKey' | translate }}</button> }</li>
          } @empty { <li class="muted">{{ 'tableHealth.noLookups' | translate }}</li> }
        </ul>
      </section>

      <section class="card">
        <h2>{{ 'tableHealth.indexes' | translate }}</h2>
        <p class="muted">{{ 'tableHealth.indexesHint' | translate }}</p>
        @if (errors()['indexes']; as message) { <p class="muted">{{ message }}</p> }
        @if (advice(); as a) {
          <ul class="row-list">
            @for (p of a.proposals; track p.attribute) {
              <li><span class="row-text">{{ nameOf(p.attribute) }}<span class="row-note">{{ 'tableHealth.slowCalls' | translate: { count: p.calls, n: format.number(p.calls), ms: format.number(p.worst_mean_ms) } }}</span></span>
                @if (p.field_id) { <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="applyIndex(p.field_id)" data-apply-index>{{ 'tableHealth.applyIndex' | translate }}</button> }</li>
            } @empty { <li class="muted">{{ (a.available ? 'tableHealth.noProposals' : 'tableHealth.noStatistics') | translate }}</li> }
          </ul>
        }
      </section>

      <section class="card field-stack">
        <h2>{{ 'tableHealth.partition' | translate }}</h2>
        @if (errors()['partition']; as message) { <p class="muted">{{ message }}</p> }
        @if (partition(); as p) {
          <p>{{ 'tableHealth.mode.' + p.storage_mode | translate }}</p>
          @if (p.run; as run) {
            <p data-partition-run>{{ 'fieldChange.run.state.' + run.status | translate }}</p>
            @if (percent() !== null) { <progress max="100" [value]="percent()" [attr.aria-label]="'fieldChange.run.progress' | translate: { percent: percent() }"></progress> }
            @if (run.error_message) { <p class="field-error" dir="auto">{{ run.error_message }}</p> }
          }
          @if (p.old_table_kept) { <p class="muted">{{ 'tableHealth.oldKept' | translate: { table: p.entity + '__old' } }}</p> }
          @if (canPartition(p)) {
            <p class="hint">{{ 'tableHealth.partitionHint' | translate }}</p>
            <div><button type="button" class="btn" [disabled]="busy()" (click)="startPartition()" data-start-partition>{{ 'tableHealth.startPartition' | translate }}</button></div>
          }
        }
      </section>
    </div>
  `,
})
export class TableHealthComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  /** The entity's id. */
  readonly entityId = input.required<string>();
  /** Its lookup fields. */
  readonly lookups = input<readonly LookupField[]>([]);

  readonly health = signal<TableHealth | null>(null);
  readonly orphans = signal<OrphanCount[] | null>(null);
  /** The table is too large to be counted while somebody waits, and nobody had it counted yet. */
  readonly mustCount = signal(false);
  readonly keys = signal<LookupKeyRow[]>([]);
  readonly advice = signal<IndexAdvice | null>(null);
  readonly partition = signal<PartitionStatus | null>(null);
  readonly errors = signal<Record<string, string>>({});
  readonly busy = signal(false);
  readonly notice = signal<string | null>(null);
  readonly actionError = signal<string | null>(null);
  protected readonly percent = computed(() => copiedPercent(this.partition()));
  protected readonly canKey = canKey;
  protected readonly canPartition = canPartition;

  constructor() {
    effect(() => {
      const id = this.entityId();
      const lookups = this.lookups();
      untracked(() => this.load(id, lookups));
    });
  }

  protected nameOf(field: string): string {
    return this.lookups().find(one => one.logicalname === field)?.label ?? humanise(field);
  }

  protected named(fields: readonly string[]): string[] {
    return fields.map(field => this.nameOf(field));
  }

  private base(id: string): string {
    return `/api/v1/admin/entities/${encodeURIComponent(id)}`;
  }

  private fail(part: string, e: ApiError): void {
    this.errors.update(all => ({ ...all, [part]: this.lang.errorText(e) }));
  }

  load(id: string, lookups: readonly LookupField[]): void {
    this.errors.set({});
    this.mustCount.set(false);
    this.sdk.get<TableHealth>(`${this.base(id)}/health`).subscribe({
      next: h => this.health.set(h),
      error: (e: ApiError) => this.fail('health', e),
    });
    this.sdk.get<{ items: OrphanCount[] }>(`${this.base(id)}/orphans`, { query: { page: 1, page_size: 100 } }).subscribe({
      next: page => this.orphans.set(page.items ?? []),
      error: (e: ApiError) => { this.mustCount.set(e.code === 'orphan_scan_required'); this.fail('orphans', e); },
    });
    this.sdk.get<IndexAdvice>(`${this.base(id)}/index-proposals`).subscribe({
      next: a => this.advice.set(a),
      error: (e: ApiError) => this.fail('indexes', e),
    });
    this.loadPartition(id);
    const reads: Observable<LookupKeyRow>[] = lookups.map(field =>
      this.sdk.get<LookupKey>(`${this.base(id)}/fields/${encodeURIComponent(field.id)}/foreign-key`).pipe(
        map(key => ({ field, key })),
        catchError(() => of({ field, key: null })),
      ));
    if (reads.length) forkJoin(reads).subscribe(rows => this.keys.set(rows));
    else this.keys.set([]);
  }

  private loadPartition(id: string): void {
    this.sdk.get<PartitionStatus>(`${this.base(id)}/partition`).subscribe({
      next: p => this.partition.set(p),
      error: (e: ApiError) => this.fail('partition', e),
    });
  }

  private act(call: Observable<unknown>, notice: string): void {
    this.busy.set(true);
    this.notice.set(null);
    this.actionError.set(null);
    call.subscribe({
      next: () => {
        this.busy.set(false);
        this.notice.set(notice);
        this.load(this.entityId(), this.lookups());
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.actionError.set(this.lang.errorText(e));
      },
    });
  }

  count(): void {
    this.act(this.sdk.post('/api/v1/admin/data-step-runs/orphan-scans', { body: { entity_id: this.entityId() } }), 'tableHealth.counting');
  }

  addKey(field: LookupField): void {
    this.act(
      this.sdk.post(`${this.base(this.entityId())}/fields/${encodeURIComponent(field.id)}/foreign-key`, { body: {} }),
      'tableHealth.keyAdded',
    );
  }

  /** An index proposal is applied by making the field filterable, which builds its index. */
  applyIndex(fieldId: string): void {
    this.act(
      this.sdk.patch(`${this.base(this.entityId())}/fields/${encodeURIComponent(fieldId)}`, { body: { is_filterable: true } }),
      'tableHealth.indexApplied',
    );
  }

  startPartition(): void {
    this.act(this.sdk.post(`${this.base(this.entityId())}/partition`, { body: {} }), 'tableHealth.partitionStarted');
  }
}
