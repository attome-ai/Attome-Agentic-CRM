import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiError, LangService, LocalFormat, type Page, SdkService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, type DataColumn, DataTableComponent, MessageComponent, ModalComponent, PageHeaderComponent, type Tone } from '@attome/base/ui';
import { DefinitionKindPipe } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';
import { type Observable, map } from 'rxjs';

/** `model_admin::MetadataVersionView`. */
export interface MetadataVersion {
  version: number;
  published_at: string;
  published_by: string | null;
  current: boolean;
  /** How many servers moved to it. */
  nodes: number;
}

/** What going to a version would change; each item is `<kind>:<name>`. */
export interface VersionPreview { added: string[]; removed: string[]; changed: string[] }

/** One thing that would change. */
export interface VersionChange { key: string; kind: string; name: string; how: 'added' | 'removed' | 'changed' }

const BASE = '/api/v1/admin/metadata';
const PAGE_SIZE = 20;
const TONES: Record<VersionChange['how'], Tone> = { added: 'good', removed: 'danger', changed: 'info' };

/** A preview as lines, what goes away first. Pure. */
export function changesOf(preview: VersionPreview): VersionChange[] {
  return (['removed', 'changed', 'added'] as const).flatMap(how => preview[how].map(key => {
    const at = key.indexOf(':');
    return { key, how, kind: key.slice(0, Math.max(at, 0)), name: key.slice(at + 1) };
  }));
}

/**
 * Y8-T12: every published version of the definitions, the one in use, and
 * when each server moved to it. An older one opens with what going back to it
 * would change (A22-T4), and can be put in use again.
 */
@Component({
  selector: 'xrm-metadata-versions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, DefinitionKindPipe, MessageComponent, ModalComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'metadataVersions.title' | translate" [lead]="'metadataVersions.lead' | translate">
        @if (total() > 1) { <button type="button" class="btn" data-testid="rollback" [disabled]="busy()" (click)="rollback()"><i class="las la-undo" aria-hidden="true"></i>{{ 'metadataVersions.rollback' | translate }}</button> }
      </base-page-header>
      @if (done(); as text) { <p class="notice" data-tone="good" role="status" data-testid="moved"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      <base-data-table rowKey="version" testId="versions" [columns]="columns()" [rows]="versions.value()?.items" [error]="versions.error()" [total]="total()" [at]="page()" [pageSize]="pageSize" (turned)="page.set($event)"
                       [label]="'metadataVersions.title' | translate" [emptyHeading]="'metadataVersions.none' | translate" (retry)="reload()">
        <ng-template [baseCell]="versions.value()?.items" column="version" let-one>
          <button type="button" class="btn-link" [attr.data-version]="one.version" (click)="open.set(one)">{{ nameOf(one) }}</button>
        </ng-template>
      </base-data-table>

      <base-modal side wide testId="version" [open]="open() !== null" [heading]="heading()" (closed)="open.set(null)">
        @if (open(); as one) {
          @if (!one.current) {
            <h3>{{ 'metadataVersions.wouldChange' | translate }}</h3>
            @if (changes.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
            @else if (changes.value(); as list) {
              <ul class="row-list" data-testid="changes">
                @for (change of list; track change.how + change.key) {
                  <li><span class="row-text"><span dir="auto">{{ change.name }}</span><span class="row-note">{{ change.kind | definitionKind }}</span></span>
                    <span class="badge" [attr.data-tone]="tones[change.how]">{{ 'metadataVersions.how.' + change.how | translate }}</span></li>
                } @empty { <li class="muted">{{ 'metadataVersions.same' | translate }}</li> }
              </ul>
            } @else { <base-message kind="loading" [rows]="3" /> }
          }
          <h3>{{ 'metadataVersions.servers' | translate }}</h3>
          <base-data-table rowKey="node_id" testId="servers" [columns]="serverColumns()" [rows]="servers.value()" [error]="servers.error()" [label]="'metadataVersions.servers' | translate"
                           [emptyHeading]="'metadataVersions.noServers' | translate" (retry)="reload()" />
        }
        <ng-container modalActions>
          <button type="button" class="btn" (click)="open.set(null)">{{ 'ui.close' | translate }}</button>
          @if (open() && !open()!.current) { <button type="button" class="btn btn-primary" data-testid="switch" [disabled]="busy()" (click)="use(open()!)">{{ 'metadataVersions.use' | translate }}</button> }
        </ng-container>
      </base-modal>
    </section>
  `,
})
export class MetadataVersionsComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(RecordNames);
  private readonly dialog = inject(DialogService);

  protected readonly pageSize = PAGE_SIZE;
  protected readonly tones = TONES;
  private readonly turn = signal(0);
  protected readonly page = signal(1);
  protected readonly versions = answerTo(() => ({ page: this.page(), turn: this.turn() }), ({ page }) =>
    this.sdk.get<Page<MetadataVersion>>(`${BASE}/versions`, { query: { page: String(page), page_size: String(PAGE_SIZE) } }));
  protected readonly total = computed(() => this.versions.value()?.total ?? 0);
  protected readonly open = signal<MetadataVersion | null>(null);
  private readonly opened = () => {
    const one = this.open();
    return one && { ...one, turn: this.turn() };
  };
  protected readonly changes = answerTo(() => {
    const one = this.opened();
    return one?.current ? null : one;
  }, ({ version }) => this.sdk.get<VersionPreview>(`${BASE}/versions/${version}/preview`).pipe(map(changesOf)));
  protected readonly servers = answerTo(this.opened, ({ version }) =>
    this.sdk.get<Page<{ node_id: string; switched_at: string }>>(`${BASE}/versions/${version}/nodes`, { query: { page: '1', page_size: '100' } }).pipe(map(found => found.items)));

  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);
  protected readonly heading = computed(() => {
    const one = this.open();
    return one ? this.nameOf(one) : '';
  });

  protected readonly columns = computed<DataColumn<MetadataVersion>[]>(() => {
    const say = (key: string) => this.lang.translate(`metadataVersions.${key}`);
    return [
      { key: 'version', label: say('version'), sortable: false },
      { key: 'current', label: say('state'), kind: 'status', value: one => one.current ? say('current') : null, tone: () => 'good', sortable: false },
      { key: 'published_at', label: say('published'), kind: 'moment', sortable: false },
      { key: 'published_by', label: say('by'), value: one => one.published_by ? this.names.record(PERSON, one.published_by) : say('platform'), sortable: false },
      { key: 'nodes', label: say('servers'), kind: 'number', sortable: false },
    ];
  });
  protected readonly serverColumns = computed<DataColumn<{ node_id: string; switched_at: string }>[]>(() => [
    { key: 'node_id', label: this.lang.translate('metadataVersions.server'), kind: 'code' },
    { key: 'switched_at', label: this.lang.translate('metadataVersions.since'), kind: 'moment' },
  ]);

  protected nameOf(one: MetadataVersion): string {
    return this.lang.translate('metadataVersions.name', { n: this.format.number(one.version) });
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected async use(one: MetadataVersion): Promise<void> {
    if (await this.sure('use', { name: this.nameOf(one) })) this.move(this.sdk.post<{ to: number }>(`${BASE}/versions/${one.version}/switch`, { body: {} }));
  }

  protected async rollback(): Promise<void> {
    if (await this.sure('rollback')) this.move(this.sdk.post<{ to: number }>(`${BASE}/rollback`, { body: {} }));
  }

  private sure(what: 'use' | 'rollback', values: Record<string, string> = {}): Promise<boolean> {
    const say = (key: string) => this.lang.translate(`metadataVersions.${key}`, values);
    return this.dialog.confirm({ title: say(`${what}Title`), message: say(`${what}Text`), confirmText: say(what) });
  }

  private move(call: Observable<{ to: number }>): void {
    this.busy.set(true);
    this.done.set(null);
    this.failed.set(null);
    call.subscribe({
      next: ({ to }) => {
        this.busy.set(false);
        this.open.set(null);
        this.done.set(this.lang.translate('metadataVersions.moved', { n: this.format.number(to) }));
        this.reload();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.open.set(null);
        this.failed.set(this.lang.errorText(e));
      },
    });
  }
}
