import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, type Tone } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { type Observable, map } from 'rxjs';

import { type ServicePart, partNames } from './incidents.component';

/** `attome_ops::maintenance::Maintenance`. */
export interface MaintenanceWindow {
  id: string;
  title_en: string;
  title_ar: string | null;
  components: string[];
  starts_at: string;
  ends_at: string;
  audience: 'internal' | 'public';
  cancelled_at: string | null;
  row_version: number;
}

/** What the form holds; the times as a `datetime-local` field has them. */
interface WindowForm { title_en: string; title_ar: string; starts: string; ends: string; audience: string; components: readonly string[] }

const EMPTY: WindowForm = { title_en: '', title_ar: '', starts: '', ends: '', audience: 'public', components: [] };
const DAY = 86_400_000;
/** The page shows the last month and the year ahead (the server takes at most 400 days). */
const BACK = 30;
const AHEAD = 365;

export type WindowState = 'cancelled' | 'over' | 'running' | 'planned';
const TONES: Record<WindowState, Tone> = { cancelled: 'neutral', over: 'neutral', running: 'warning', planned: 'info' };

/** Where a window stands at `now`. Pure. */
export function stateOf(window: MaintenanceWindow, now = Date.now()): WindowState {
  if (window.cancelled_at) return 'cancelled';
  if (Date.parse(window.ends_at) <= now) return 'over';
  return Date.parse(window.starts_at) <= now ? 'running' : 'planned';
}

/** Why a window cannot be planned, as a catalogue key, or `null`. Pure. */
export function windowProblem(titleEn: string, titleAr: string, starts: string | null, ends: string | null, now = Date.now()): string | null {
  if (!titleEn.trim() || !titleAr.trim()) return 'ops.status.bothTitles';
  if (!starts || !ends) return 'ops.status.needTimes';
  if (Date.parse(ends) <= Date.parse(starts)) return 'ops.status.endAfterStart';
  if (Date.parse(starts) <= now) return 'ops.status.startInFuture';
  return null;
}

/**
 * AB11-T9: planned maintenance: what comes and what was in the last month.
 * Everybody it is meant for sees it announced a day before it starts.
 */
@Component({
  selector: 'attome-ops-maintenance',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'ops.status.maintenance' | translate" [lead]="'ops.status.maintenanceLead' | translate">
        @if (mayPlan()) { <button type="button" class="btn btn-primary" data-testid="om-new" (click)="begin(null)">{{ 'ops.status.planWindow' | translate }}</button> }
      </base-page-header>
      @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (!form() && failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      <base-data-table testId="om-list" sort="-starts_at" [columns]="columns()" [rows]="windows.value()" [error]="windows.error()"
                       [label]="'ops.status.maintenance' | translate" [emptyHeading]="'ops.status.noMaintenance' | translate" [emptyText]="'ops.status.noMaintenanceText' | translate" (retry)="reload()">
        <ng-template [baseRowActions]="windows.value()" let-window>
          @if (mayPlan() && state(window) !== 'over' && state(window) !== 'cancelled') {
            @if (state(window) === 'planned') {
              <button type="button" class="btn btn-sm" [attr.data-change]="window.id" (click)="begin(window)">{{ 'ops.status.change' | translate }}</button>
            }
            <button type="button" class="btn btn-sm btn-danger" [attr.data-cancel]="window.id" [disabled]="busy()" (click)="cancel(window)">{{ 'ops.status.cancelWindow' | translate }}</button>
          }
        </ng-template>
      </base-data-table>

      <base-modal side testId="om-form" [open]="form() !== null" [heading]="(changing() ? 'ops.status.changeWindow' : 'ops.status.planWindow') | translate" (closed)="form.set(null)">
        @if (form(); as entered) {
          <form id="window-form" class="field-stack" (submit)="$event.preventDefault(); save(entered)">
            <label class="field"><span>{{ 'ops.status.titleEn' | translate }}</span>
              <input dir="ltr" required maxlength="200" data-testid="om-title-en" [value]="entered.title_en" (input)="fill({ title_en: $any($event.target).value })" /></label>
            <label class="field"><span>{{ 'ops.status.titleAr' | translate }}</span>
              <input dir="rtl" required maxlength="200" data-testid="om-title-ar" [value]="entered.title_ar" (input)="fill({ title_ar: $any($event.target).value })" /></label>
            <div class="form-row-2">
              <label class="field"><span>{{ 'ops.status.starts' | translate }}</span>
                <input type="datetime-local" required data-testid="om-starts" [value]="entered.starts" (input)="fill({ starts: $any($event.target).value })" /></label>
              <label class="field"><span>{{ 'ops.status.ends' | translate }}</span>
                <input type="datetime-local" required data-testid="om-ends" [value]="entered.ends" (input)="fill({ ends: $any($event.target).value })" /></label>
            </div>
            <label class="field"><span>{{ 'ops.status.audience' | translate }}</span>
              <select data-testid="om-audience" (change)="fill({ audience: $any($event.target).value })">
                <option value="public" [selected]="entered.audience === 'public'">{{ 'ops.status.public' | translate }}</option>
                <option value="internal" [selected]="entered.audience === 'internal'">{{ 'ops.status.internal' | translate }}</option>
              </select></label>
            <fieldset>
              <legend>{{ 'ops.status.components' | translate }}</legend>
              @for (part of parts.value() ?? []; track part.key) {
                <label class="checkbox-row"><input type="checkbox" [attr.data-part]="part.key" [checked]="entered.components.includes(part.key)" (change)="toggle(part.key)" />{{ arabic() ? part.name_ar : part.name_en }}</label>
              }
            </fieldset>
            @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert" data-testid="om-problem"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
          </form>
        }
        <ng-container modalActions>
          <button type="button" class="btn" (click)="form.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="window-form" class="btn btn-primary" data-testid="om-plan" [disabled]="busy()">{{ (changing() ? 'ops.status.save' : 'ops.status.plan') | translate }}</button>
        </ng-container>
      </base-modal>
    </section>
  `,
})
export class MaintenanceComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly dialog = inject(DialogService);
  protected readonly state = (window: MaintenanceWindow) => stateOf(window);
  protected readonly arabic = computed(() => this.lang.current() === 'ar');

  private readonly turn = signal(0);
  protected readonly windows = answerTo(() => this.turn() + 1, () => {
    const now = Date.now();
    const query = { from: new Date(now - BACK * DAY).toISOString(), to: new Date(now + AHEAD * DAY).toISOString() };
    return this.sdk.get<{ items: MaintenanceWindow[] }>('/api/v1/ops/maintenance', { query }).pipe(map(page => page.items));
  });
  protected readonly parts = answerTo(() => true, () => this.sdk.get<{ components: ServicePart[] }>('/api/v1/ops/status').pipe(map(status => status.components ?? [])));

  protected readonly mayPlan = signal(false);
  /** The form while it is open, and the window it changes. */
  protected readonly form = signal<WindowForm | null>(null);
  protected readonly changing = signal<MaintenanceWindow | null>(null);
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<MaintenanceWindow>[]>(() => {
    const say = (key: string) => this.lang.translate(`ops.status.${key}`);
    return [
      { key: 'title', label: say('title'), value: window => this.titleOf(window), note: window => this.format.list(partNames(window.components, this.parts.value() ?? [], this.arabic())) },
      { key: 'state', label: say('stateLabel'), kind: 'status', value: window => say(`window.${stateOf(window)}`), tone: window => TONES[stateOf(window)] },
      { key: 'starts_at', label: say('starts'), kind: 'moment' },
      { key: 'ends_at', label: say('ends'), kind: 'moment' },
      { key: 'audience', label: say('audience'), value: window => say(window.audience) },
    ];
  });

  constructor() {
    const access = inject(AccessService);
    access.ready().subscribe(() => this.mayPlan.set(access.hasPrivilege('ops.incident.publish')));
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected begin(window: MaintenanceWindow | null): void {
    this.failed.set(null);
    this.done.set(null);
    this.changing.set(window);
    this.form.set(window ? {
      title_en: window.title_en, title_ar: window.title_ar ?? '', audience: window.audience, components: window.components,
      starts: this.format.toInput(window.starts_at), ends: this.format.toInput(window.ends_at),
    } : EMPTY);
  }

  protected fill(change: Partial<WindowForm>): void {
    this.form.update(form => form && { ...form, ...change });
  }

  protected toggle(key: string): void {
    const chosen = this.form()?.components ?? [];
    this.fill({ components: chosen.includes(key) ? chosen.filter(one => one !== key) : [...chosen, key] });
  }

  protected save(entered: WindowForm): void {
    const [starts_at, ends_at] = [this.format.fromInput(entered.starts), this.format.fromInput(entered.ends)];
    const problem = windowProblem(entered.title_en, entered.title_ar, starts_at, ends_at);
    if (problem) {
      this.failed.set(this.lang.translate(problem));
      return;
    }
    const { audience, components } = entered;
    const body = { title_en: entered.title_en.trim(), title_ar: entered.title_ar.trim(), starts_at, ends_at, audience, components };
    const changed = this.changing();
    this.run(changed
      ? this.sdk.patch(this.path(changed), { body, ifMatch: changed.row_version })
      : this.sdk.post('/api/v1/ops/maintenance', { body }), 'planned');
  }

  protected async cancel(window: MaintenanceWindow): Promise<void> {
    const sure = await this.dialog.confirm({
      title: this.lang.translate('ops.status.cancelTitle'), variant: 'danger',
      message: this.lang.translate('ops.status.cancelText', { title: this.titleOf(window), day: this.format.moment(window.starts_at) }),
      confirmText: this.lang.translate('ops.status.cancelWindow'), cancelText: this.lang.translate('ops.status.keepWindow'),
    });
    if (sure) this.run(this.sdk.post(`${this.path(window)}/cancel`, { body: {} }, { ifMatch: window.row_version }), 'windowCancelled');
  }

  private path(window: MaintenanceWindow): string {
    return `/api/v1/ops/maintenance/${encodeURIComponent(window.id)}`;
  }

  private titleOf(window: MaintenanceWindow): string {
    return this.arabic() && window.title_ar ? window.title_ar : window.title_en;
  }

  private run(call: Observable<unknown>, words: string): void {
    this.busy.set(true);
    this.failed.set(null);
    this.done.set(null);
    call.subscribe({
      next: () => {
        this.busy.set(false);
        this.form.set(null);
        this.done.set(this.lang.translate(`ops.status.${words}`));
        this.reload();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.failed.set(this.lang.errorText(e));
      },
    });
  }
}
