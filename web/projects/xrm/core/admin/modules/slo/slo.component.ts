import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, ModalComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { type Observable, map } from 'rxjs';

/** `attome_api::slo_admin::SloTargets`. */
export interface SloTargets {
  p50_ms: number | null;
  p95_ms: number | null;
  p99_ms: number | null;
}

/** `attome_api::slo_admin::SloOverride`. */
export interface SloOverride {
  p95_ms: number;
  p99_ms: number;
  row_version: number;
  updated_by: string;
  updated_at: string;
}

/** `attome_api::slo_admin::SloClassStatus`. */
export interface SloClass {
  id: string;
  name_en: string;
  name_ar: string;
  kind: string;
  status: 'ok' | 'at_risk' | 'exhausted' | 'unmeasured';
  target: SloTargets | null;
  override: SloOverride | null;
  budget_remaining: number | null;
  error_ratio_30d: number | null;
}

/** How much of the failures it may have is left, 0 to 1, or null. */
export function roomLeft(level: SloClass): number | null {
  return level.budget_remaining === null ? null : Math.min(1, Math.max(0, level.budget_remaining));
}

/** The targets in force: the deployment's own, else the usual ones. */
export function effectiveTargets(level: SloClass): { p95: number | null; p99: number | null } {
  if (level.override) return { p95: level.override.p95_ms, p99: level.override.p99_ms };
  return { p95: level.target?.p95_ms ?? null, p99: level.target?.p99_ms ?? null };
}

/** The server takes a target of half to three times the usual one. */
export function allowed(usual: number): { min: number; max: number } {
  return { min: Math.ceil(usual / 2), max: Math.floor(usual * 3) };
}

/** AA13-T11: how reliably and how fast the server has answered in the last 30 days, against its targets. */
@Component({
  selector: 'xrm-slo',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'sloPage.title' | translate" [lead]="'sloPage.lead' | translate" />
      @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      <base-data-table rowKey="id" testId="service-levels" [columns]="columns()" [rows]="shown()" [error]="levels.error()" [searchFrom]="1000"
                       [label]="'sloPage.title' | translate" [emptyHeading]="'sloPage.none' | translate" (retry)="reload()">
        <ng-template [baseRowActions]="shown()" let-level>
          @if (level.target?.p95_ms) {
            <button type="button" class="btn btn-sm" [attr.data-change]="level.id" (click)="edit(level)">{{ 'sloPage.change' | translate }}</button>
          }
        </ng-template>
      </base-data-table>
      @if (hidden(); as count) {
        <div class="notice"><i class="las la-info-circle" aria-hidden="true"></i>
          <p>{{ 'sloPage.hidden' | translate: { count, n: format.number(count) } }}</p>
          <button type="button" class="btn btn-sm" data-testid="show-all" (click)="all.set(true)">{{ 'sloPage.showAll' | translate }}</button>
        </div>
      }

      <base-modal testId="target-change" [open]="editing() !== null" [heading]="heading()" (closed)="editing.set(null)">
        @if (editing(); as level) {
          <form id="target-form" class="field-stack" (submit)="$event.preventDefault(); save(level)">
            @for (one of limits(); track one.key) {
              <label class="field"><span>{{ 'sloPage.' + one.key | translate }}</span>
                <input type="number" step="1" required [attr.data-testid]="one.key" [min]="one.min" [max]="one.max" [value]="draft()[one.key]" (input)="write(one.key, $any($event.target).valueAsNumber)" />
                <span class="hint">{{ 'sloPage.range' | translate: { min: format.number(one.min), max: format.number(one.max), usual: format.number(one.usual) } }}</span></label>
            }
            @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
          </form>
        }
        <ng-container modalActions>
          @if (editing()?.override) {
            <button type="button" class="btn" data-testid="use-usual" [disabled]="busy()" (click)="useUsual()">{{ 'sloPage.useUsual' | translate }}</button>
          }
          <button type="button" class="btn" (click)="editing.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="target-form" class="btn btn-primary" data-testid="target-save" [disabled]="busy()">{{ 'sloPage.save' | translate }}</button>
        </ng-container>
      </base-modal>
    </section>
  `,
})
export class SloComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  private readonly turn = signal(0);
  protected readonly levels = answerTo(() => this.turn() + 1, () => this.sdk.get<{ classes: SloClass[] }>('/api/v1/admin/slo').pipe(map(body => body.classes)));
  protected readonly all = signal(false);
  protected readonly shown = computed(() => {
    const levels = this.levels.value();
    return this.all() ? levels : levels?.filter(level => level.status !== 'unmeasured');
  });
  protected readonly hidden = computed(() => (this.levels.value()?.length ?? 0) - (this.shown()?.length ?? 0));

  protected readonly editing = signal<SloClass | null>(null);
  protected readonly draft = signal({ p95: 0, p99: 0 });
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);
  protected readonly heading = computed(() => {
    const level = this.editing();
    return level ? this.nameOf(level) : '';
  });
  /** The fields of the dialog with what each may hold. */
  protected readonly limits = computed(() => {
    const usual = this.editing()?.target;
    return (['p95', 'p99'] as const).flatMap(key => {
      const value = usual?.[`${key}_ms`];
      return value ? [{ key, usual: value, ...allowed(value) }] : [];
    });
  });

  protected readonly columns = computed<DataColumn<SloClass>[]>(() => {
    const say = (key: string) => this.lang.translate(`sloPage.${key}`);
    return [
      { key: 'name', label: say('what'), value: level => this.nameOf(level) },
      { key: 'status', label: say('state'), kind: 'status', value: level => say(`status.${level.status}`),
        tone: level => ({ ok: 'good', at_risk: 'warning', exhausted: 'danger', unmeasured: 'neutral' } as const)[level.status] },
      { key: 'room', label: say('room'), kind: 'number', value: roomLeft, written: level => this.format.percent(roomLeft(level)) },
      { key: 'failed', label: say('failed'), kind: 'number', value: level => level.error_ratio_30d, written: level => this.format.percent(level.error_ratio_30d, 2) },
      { key: 'target', label: say('target'), value: level => this.targetOf(level), note: level => level.override ? say('own') : null },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected edit(level: SloClass): void {
    const { p95, p99 } = effectiveTargets(level);
    this.draft.set({ p95: p95 ?? 0, p99: p99 ?? 0 });
    this.done.set(null);
    this.failed.set(null);
    this.editing.set(level);
  }

  protected write(key: 'p95' | 'p99', value: number): void {
    this.draft.update(draft => ({ ...draft, [key]: value }));
  }

  protected save(level: SloClass): void {
    const { p95, p99 } = this.draft();
    // A level without a 99% target of its own still needs one that is not below the other.
    const body = { p95_ms: p95, p99_ms: Math.max(p95, p99), row_version: level.override?.row_version ?? null };
    this.run(this.sdk.put(`/api/v1/admin/slo/targets/${encodeURIComponent(level.id)}`, { body }), 'saved', level);
  }

  protected useUsual(): void {
    const level = this.editing();
    if (level) this.run(this.sdk.delete(`/api/v1/admin/slo/targets/${encodeURIComponent(level.id)}`), 'usualAgain', level);
  }

  private run(call: Observable<unknown>, words: string, level: SloClass): void {
    this.busy.set(true);
    this.failed.set(null);
    call.subscribe({
      next: () => {
        this.busy.set(false);
        this.editing.set(null);
        this.done.set(this.lang.translate(`sloPage.${words}`, { name: this.nameOf(level) }));
        this.reload();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.failed.set(this.lang.errorText(e));
      },
    });
  }

  private nameOf(level: SloClass): string {
    const key = `sloPage.name.${level.id}`;
    const words = this.lang.translate(key);
    return words === key ? (this.lang.current() === 'ar' ? level.name_ar : level.name_en) : words;
  }

  /** "95% within 30 ms, 99% within 60 ms". */
  private targetOf(level: SloClass): string | null {
    const { p95, p99 } = effectiveTargets(level);
    if (p95 === null) return null;
    const time = (ms: number) => this.format.number(ms, { style: 'unit', unit: 'millisecond' });
    return this.lang.translate(p99 === null ? 'sloPage.within95' : 'sloPage.within', { most: time(p95), nearly: time(p99 ?? 0) });
  }
}
