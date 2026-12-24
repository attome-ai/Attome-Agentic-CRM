import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { ApiError, AuthService, LangService, TranslatePipe } from '@attome/base';
import { CellDirective, DataColumn, DataTableComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { EntityService } from '@attome/xrm/core/entity/data';
import { RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { FOLLOW_ENTITY } from './follow-button.component';

/** One record the person follows. */
export interface FollowedRecord {
  followId: string;
  entity: string;
  recordId: string;
  since: string;
}

/** Most follows listed. */
const MAX_FOLLOWS = 200;

/**
 * C2-T2: the records the signed-in person follows, newest first, each
 * linking to its record with a way to stop following it.
 */
@Component({
  selector: 'xrm-following-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, PageHeaderComponent, RecordNameComponent, RowActionsDirective, TranslatePipe],
  template: `
    <div class="page-stack">
      <base-page-header [heading]="'follow.listTitle' | translate" [lead]="'follow.listLead' | translate" />
      @if (failed(); as message) {
        <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
      }
      <base-data-table [columns]="columns()" [rows]="rows()" [loading]="!loaded()" [error]="error()" [label]="'follow.listTitle' | translate" rowKey="followId"
                       [emptyHeading]="'follow.empty' | translate" [emptyText]="'follow.emptyText' | translate" testId="following" (retry)="load()">
        <ng-template [baseCell]="rows()" column="name" let-row><xrm-record-name [entity]="row.entity" [id]="row.recordId" link /></ng-template>
        <ng-template [baseRowActions]="rows()" let-row>
          <button type="button" class="btn btn-sm" [attr.title]="'follow.unfollowHint' | translate" (click)="unfollow(row)">{{ 'follow.unfollow' | translate }}</button>
        </ng-template>
      </base-data-table>
    </div>
  `,
})
export class FollowingListComponent implements OnInit {
  private readonly entities = inject(EntityService);
  private readonly auth = inject(AuthService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);

  readonly rows = signal<FollowedRecord[]>([]);
  readonly loaded = signal(false);
  /** Why the list could not be loaded. */
  readonly error = signal<string | null>(null);
  /** Why a record is still followed. */
  readonly failed = signal('');

  readonly columns = computed<DataColumn<FollowedRecord>[]>(() => [
    { key: 'name', label: this.lang.translate('follow.record'), value: row => this.names.record(row.entity, row.recordId) ?? '' },
    { key: 'entity', label: this.lang.translate('follow.type'), value: row => this.names.type(row.entity)?.name ?? '' },
    { key: 'since', label: this.lang.translate('follow.since'), kind: 'day', wideOnly: true },
  ]);

  ngOnInit(): void { this.load(); }

  load(): void {
    const user = this.auth.userId();
    this.error.set(null);
    this.loaded.set(!user);
    if (!user) return;
    this.entities.list(FOLLOW_ENTITY, {
      filters: [{ field: 'user_id', op: 'eq', value: user }],
      sorts: [{ field: 'created_at', dir: 'desc' }],
      limit: MAX_FOLLOWS,
    }).subscribe({
      next: page => {
        this.rows.set(page.data.map(r => ({
          followId: r.id,
          entity: String(r.data['entity_name'] ?? ''),
          recordId: String(r.data['record_id'] ?? ''),
          since: r.created_at,
        })));
        this.loaded.set(true);
      },
      error: (e: ApiError) => { this.error.set(this.lang.errorText(e)); this.loaded.set(true); },
    });
  }

  unfollow(row: FollowedRecord): void {
    this.failed.set('');
    this.entities.delete(FOLLOW_ENTITY, row.followId).subscribe({
      next: () => this.rows.update(rows => rows.filter(r => r.followId !== row.followId)),
      error: (e: ApiError) => this.failed.set(this.lang.errorText(e)),
    });
  }
}
