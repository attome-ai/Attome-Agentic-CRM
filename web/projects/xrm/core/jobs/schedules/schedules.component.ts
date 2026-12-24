import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { SettingsService } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';

import { jobName } from '../job-names';
import { scheduleWords } from './schedule-words';

/** `attome_api::schedules_admin::ScheduleItem`. */
export interface ScheduleItem {
  kind: 'flow' | 'report' | 'platform';
  id: string;
  name: string;
  owner: string | null;
  schedule: string;
  next_run_at: string | null;
  last_run_at: string | null;
  last_result: string | null;
  paused: boolean;
  can_pause: boolean;
}

/** One stretch of quiet hours, `HH:MM` in the deployment's time. */
export interface QuietWindow { start: string; end: string }

const QUIET_KEY = 'jobs.quiet_windows';
const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

/** The quiet hours a setting's value holds; what is not a time is left out. */
export function quietWindowsOf(value: unknown): QuietWindow[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((window): window is QuietWindow => TIME.test((window as QuietWindow | null)?.start ?? '') && TIME.test((window as QuietWindow | null)?.end ?? ''))
    .map(({ start, end }) => ({ start, end }));
}

/**
 * M12-T3: everything that runs by the clock (flows, report deliveries, the
 * product's own upkeep) and the quiet hours in which heavy work waits. Flows
 * and report deliveries can be paused here; upkeep cannot.
 */
@Component({
  selector: 'xrm-schedules',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'schedules.title' | translate" [lead]="'schedules.lead' | translate" />
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }

      <base-data-table testId="schedules" [columns]="columns()" [rows]="rows()" [error]="schedules.error()" [label]="'schedules.title' | translate"
                       [searchLabel]="'schedules.search' | translate" [emptyHeading]="'schedules.none' | translate" (retry)="reload()">
        <ng-template [baseRowActions]="rows()" let-row>
          @if (row.can_pause) {
            <button type="button" class="btn btn-sm" [attr.data-pause]="row.id" [disabled]="busy()" (click)="pause(row)">
              {{ (row.paused ? 'schedules.resume' : 'schedules.pause') | translate }}</button>
          }
        </ng-template>
      </base-data-table>

      <form class="card field-stack" data-testid="quiet-hours" (submit)="$event.preventDefault(); save()">
        <div>
          <h2>{{ 'schedules.quiet.title' | translate }}</h2>
          <p class="muted">{{ 'schedules.quiet.lead' | translate }}</p>
        </div>
        @for (window of windows(); track $index) {
          <div class="btn-row-inline" role="group" [attr.aria-label]="'schedules.quiet.title' | translate">
            <label class="inline-field">{{ 'schedules.quiet.start' | translate }}
              <input type="time" required [value]="window.start" (input)="change($index, { start: $any($event.target).value })" /></label>
            <label class="inline-field">{{ 'schedules.quiet.end' | translate }}
              <input type="time" required [value]="window.end" (input)="change($index, { end: $any($event.target).value })" /></label>
            <button type="button" class="icon-btn" [attr.aria-label]="'schedules.quiet.remove' | translate" (click)="remove($index)"><i class="las la-trash" aria-hidden="true"></i></button>
          </div>
        }
        @if (saved()) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ 'schedules.quiet.saved' | translate }}</p> }
        <div class="btn-row-inline">
          <button type="button" class="btn" data-testid="quiet-add" (click)="add()"><i class="las la-plus" aria-hidden="true"></i>{{ 'schedules.quiet.add' | translate }}</button>
          <button type="submit" class="btn btn-primary" [disabled]="busy() || !changed()">{{ 'schedules.quiet.save' | translate }}</button>
        </div>
      </form>
    </section>
  `,
})
export class SchedulesComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly settings = inject(SettingsService);

  private readonly turn = signal(0);
  protected readonly schedules = answerTo(() => this.turn() + 1, () => this.sdk.get<{ items: ScheduleItem[] }>('/api/v1/admin/schedules'));
  protected readonly rows = computed(() => this.schedules.value()?.items);
  private readonly kept = answerTo(() => true, () => this.settings.listAdminSettings());
  protected readonly windows = linkedSignal(() => quietWindowsOf(this.kept.value()?.items.find(setting => setting.key === QUIET_KEY)?.value));
  protected readonly changed = signal(false);
  protected readonly saved = signal(false);
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<ScheduleItem>[]>(() => {
    const say = (key: string) => this.lang.translate(`schedules.${key}`);
    return [
      { key: 'name', label: say('name'), value: row => row.kind === 'platform' ? jobName(row.name, this.lang.current()) : row.name, note: row => row.owner },
      { key: 'kind', label: say('kind'), value: row => say(`kinds.${row.kind}`), choose: say('kinds.all') },
      { key: 'schedule', label: say('runs'), value: row => scheduleWords(row.schedule, this.lang, this.format) },
      { key: 'next', label: say('next'), kind: 'moment', value: row => row.paused ? null : row.next_run_at },
      { key: 'last_run_at', label: say('last'), kind: 'moment' },
      { key: 'state', label: say('state'), kind: 'status', value: row => row.paused ? 'paused' : row.last_result },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected pause(row: ScheduleItem): void {
    const action = row.paused ? 'resume' : 'pause';
    this.run(this.sdk.post<unknown>(`/api/v1/admin/schedules/${encodeURIComponent(row.kind)}/${encodeURIComponent(row.id)}/${action}`, { body: {} }), () => this.reload());
  }

  protected add(): void { this.edit([...this.windows(), { start: '08:00', end: '18:00' }]); }

  protected remove(index: number): void { this.edit(this.windows().filter((_, at) => at !== index)); }

  protected change(index: number, part: Partial<QuietWindow>): void {
    this.edit(this.windows().map((window, at) => at === index ? { ...window, ...part } : window));
  }

  protected save(): void {
    const windows = quietWindowsOf(this.windows()).filter(window => window.start !== window.end);
    this.run(this.settings.putAdminSetting(QUIET_KEY, 'deployment', windows), () => {
      this.edit(windows);
      this.changed.set(false);
      this.saved.set(true);
    });
  }

  private edit(windows: QuietWindow[]): void {
    this.windows.set(windows);
    this.changed.set(true);
    this.saved.set(false);
  }

  private run(call: ReturnType<typeof this.sdk.post<unknown>>, then: () => void): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(null);
    call.subscribe({
      next: () => {
        this.busy.set(false);
        then();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.failed.set(this.lang.errorText(e));
      },
    });
  }
}
