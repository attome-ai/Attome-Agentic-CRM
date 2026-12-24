import { ChangeDetectionStrategy, Component, DOCUMENT, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { type ApiError, LangService, LocalFormat, MomentPipe, SdkService, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, MessageComponent, ModalComponent, PageHeaderComponent } from '@attome/base/ui';
import { jobName } from '@attome/xrm/core/jobs';
import { answerTo } from '@attome/xrm/core/query/data';
import { EMPTY, fromEvent, interval, startWith, switchMap } from 'rxjs';

/** `profiler_admin::StatOut`: how often something ran and how long it took. */
export interface StatRow {
  name: string;
  count: number;
  total_ms: number;
  avg_ms: number;
  min_ms: number;
  max_ms: number;
}

/** One request, job or start, with the parts its time went to. */
export interface ApiGroup { api: StatRow; parts: StatRow[] }

/** One call as it was measured. */
export interface TraceSample { ts: number; total_ms: number; parts: { name: string; ms: number }[] }

export type ProbeKind = 'request' | 'job' | 'start';

export interface ProfileRow extends StatRow {
  kind: ProbeKind;
  /** Its part of all the time that was measured, as a part of one. */
  share: number;
  parts: StatRow[];
}

/** How often the page asks while somebody looks at it. */
export const POLL_INTERVAL_MS = 3000;
const SAMPLES = 10;

/** What a measured name belongs to: `boot…` is the server's start, `job.…` a background job, the rest are requests. Pure. */
export function kindOf(name: string): ProbeKind {
  if (name === 'boot' || name.startsWith('boot.')) return 'start';
  return name.startsWith('job.') ? 'job' : 'request';
}

export function profileRows(groups: readonly ApiGroup[]): ProfileRow[] {
  const all = groups.reduce((sum, group) => sum + group.api.total_ms, 0) || 1;
  return groups.map(({ api, parts }) => ({ ...api, parts, kind: kindOf(api.name), share: api.total_ms / all }));
}

/**
 * Where this server's time goes: every request, background job and start that
 * was measured, and for each the parts it is made of. The numbers follow
 * while the page is looked at; they do not keep an idle session alive.
 */
@Component({
  selector: 'xrm-profiler',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, MessageComponent, ModalComponent, MomentPipe, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'profilerPage.title' | translate" [lead]="'profilerPage.lead' | translate" />
      @if (rows()?.length === 0 && !error()) {
        <base-message kind="empty" icon="las la-stopwatch" data-testid="profiler-off" [heading]="'profilerPage.off' | translate" [text]="'profilerPage.offText' | translate" />
      } @else {
        <base-data-table rowKey="name" testId="profiler" sort="-total_ms" [columns]="columns()" [rows]="rows()" [error]="rows() ? null : error()"
                         [label]="'profilerPage.title' | translate" [searchLabel]="'profilerPage.search' | translate" (retry)="ask()">
          <ng-template [baseCell]="rows()" column="name" let-row>
            <button type="button" class="btn-link" [attr.data-probe]="row.name" [attr.dir]="row.kind === 'request' ? 'ltr' : null" (click)="open.set(row.name)">{{ nameOf(row) }}</button>
          </ng-template>
        </base-data-table>
      }
      <base-modal side wide testId="profiler-detail" [open]="chosen() !== null" [heading]="heading()" (closed)="open.set(null)">
        @if (chosen(); as row) {
          <h3>{{ 'profilerPage.parts' | translate }}</h3>
          <base-data-table rowKey="name" testId="profiler-parts" sort="-total_ms" [columns]="partColumns()" [rows]="row.parts" [searchable]="false"
                           [label]="'profilerPage.parts' | translate" [emptyHeading]="'profilerPage.noParts' | translate" />
          <h3>{{ 'profilerPage.latest' | translate }}</h3>
          @if (samples.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
          @else if (samples.value()?.length === 0) { <p class="muted">{{ 'profilerPage.noSamples' | translate }}</p> }
          <ul class="row-list" data-testid="profiler-samples">
            @for (sample of samples.value() ?? []; track $index) {
              <li><span class="row-text">{{ sample.ts | moment }}<span class="row-note" dir="ltr">{{ partsOf(sample) }}</span></span><strong>{{ time(sample.total_ms) }}</strong></li>
            }
          </ul>
        }
        <button type="button" modalActions class="btn" (click)="open.set(null)">{{ 'ui.close' | translate }}</button>
      </base-modal>
    </section>
  `,
})
export class ProfilerComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  protected readonly rows = signal<ProfileRow[] | undefined>(undefined);
  protected readonly error = signal<string | null>(null);
  /** The name whose parts are open; its numbers go on following. */
  protected readonly open = signal<string | null>(null);
  protected readonly chosen = computed(() => this.rows()?.find(row => row.name === this.open()) ?? null);
  protected readonly heading = computed(() => {
    const row = this.chosen();
    return row ? this.nameOf(row) : '';
  });
  protected readonly turn = signal(0);
  protected readonly samples = answerTo(() => {
    const name = this.open();
    return name === null ? null : { name, turn: this.turn() };
  }, ({ name }) => this.sdk.get<TraceSample[]>('/api/v1/admin/profiler/trace', { query: { name, limit: String(SAMPLES) } }));

  protected readonly columns = computed<DataColumn<ProfileRow>[]>(() => {
    const say = (key: string) => this.lang.translate(`profilerPage.${key}`);
    return [
      { key: 'name', label: say('what'), value: row => this.nameOf(row) },
      { key: 'kind', label: say('kind'), value: row => say(`kinds.${row.kind}`), choose: say('allKinds') },
      { key: 'share', label: say('share'), kind: 'number', written: row => this.format.percent(row.share, 1) },
      ...this.times<ProfileRow>(),
    ];
  });
  protected readonly partColumns = computed<DataColumn<StatRow>[]>(() => [
    { key: 'name', label: this.lang.translate('profilerPage.part'), kind: 'code' }, ...this.times<StatRow>(),
  ]);

  constructor() {
    const document = inject(DOCUMENT);
    fromEvent(document, 'visibilitychange').pipe(
      startWith(null),
      switchMap(() => document.visibilityState === 'visible' ? interval(POLL_INTERVAL_MS).pipe(startWith(0)) : EMPTY),
      takeUntilDestroyed(),
    ).subscribe(() => this.ask());
  }

  protected ask(): void {
    this.sdk.getBackground<ApiGroup[]>('/api/v1/admin/profiler/stats').subscribe({
      next: groups => {
        this.rows.set(profileRows(groups));
        this.error.set(null);
      },
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  protected nameOf(row: ProfileRow): string {
    if (row.kind === 'start') return this.lang.translate('profilerPage.kinds.start');
    return row.kind === 'job' ? jobName(row.name.slice('job.'.length), this.lang.current()) : row.name;
  }

  protected partsOf(sample: TraceSample): string {
    return [...sample.parts].sort((a, b) => b.ms - a.ms).map(part => `${part.name} ${this.time(part.ms)}`).join(' · ');
  }

  protected time(ms: number): string {
    return ms < 1000
      ? this.format.number(ms, { style: 'unit', unit: 'millisecond', maximumFractionDigits: ms < 10 ? 1 : 0 })
      : ms < 120_000 ? this.format.number(ms / 1000, { style: 'unit', unit: 'second', maximumFractionDigits: 1 }) : this.format.duration(ms);
  }

  private times<T extends StatRow>(): DataColumn<T>[] {
    const say = (key: string) => this.lang.translate(`profilerPage.${key}`);
    const time = (key: 'total_ms' | 'avg_ms' | 'min_ms' | 'max_ms', label: string, wideOnly = false): DataColumn<T> =>
      ({ key, label: say(label), kind: 'number', written: row => this.time(row[key]), wideOnly });
    return [{ key: 'count', label: say('count'), kind: 'number' }, time('total_ms', 'total'), time('avg_ms', 'average'), time('min_ms', 'shortest', true), time('max_ms', 'longest')];
  }
}
