import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ATTOME_CONFIG, type ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MenuComponent, ModalComponent, PageHeaderComponent } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { map } from 'rxjs';

import { timeWords } from '../words';
import { type Disaster, DisasterComponent } from './disaster.component';

/** `attome_ops::recovery_targets::RecoveryTarget`. */
export interface RecoveryTarget {
  id: string;
  profile: string;
  scenario: string;
  rpo_seconds: number;
  rto_seconds: number;
  evidence_kind: string;
  proven: boolean;
  proven_on: string | null;
  measured_rpo_seconds: number | null;
  measured_rto_seconds: number | null;
  row_version: number;
}

/** `attome_ops::live_rpo::RpoSource`. */
export interface RpoSource {
  source: string;
  value_seconds: number | null;
  target_seconds: number | null;
  status: 'ok' | 'over' | 'off';
}

interface Page<T> { items: T[] }

export const SCENARIOS = ['node_loss', 'site_loss', 'corruption', 'ransomware', 'bad_change'] as const;
const TONES = { ok: 'good', over: 'danger', off: 'neutral' } as const;
const RUNBOOKS = [['en', 'html'], ['ar', 'html'], ['en', 'pdf'], ['ar', 'pdf']] as const;

/**
 * AB3-T10: what a disaster would cost right now, what is promised for each
 * kind of it and whether a drill has proven that, the runbook to keep at
 * hand, and, for `ops.dr.declare`, declaring one and asking for its steps.
 */
@Component({
  selector: 'attome-ops-recovery',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, DisasterComponent, MenuComponent, ModalComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'ops.recovery.title' | translate" [lead]="'ops.recovery.lead' | translate">
        <base-menu testId="rc-runbook" icon="las la-book" [label]="'ops.recovery.runbook' | translate">
          @for (book of runbooks; track $index) {
            <a role="menuitem" target="_blank" rel="noopener" [attr.data-runbook]="book[0] + '-' + book[1]" [href]="runbookUrl(book[0], book[1])">{{ 'ops.recovery.book.' + book[0] + '_' + book[1] | translate }}</a>
          }
        </base-menu>
        @if (mayDeclare()) { <button type="button" class="btn btn-danger" data-testid="rc-declare" (click)="begin()">{{ 'ops.recovery.declare' | translate }}</button> }
      </base-page-header>

      @for (one of disasters.value() ?? []; track one.id) {
        <attome-ops-disaster data-testid="rc-disaster" [disaster]="one" [mayAct]="mayDeclare()" (changed)="reload()" />
      }
      @if (disasters.error(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }

      <h2>{{ 'ops.recovery.now' | translate }}</h2>
      @if (unprotected()) {
        <p class="notice" data-tone="danger" role="alert" data-testid="rc-unprotected"><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'ops.recovery.unprotected' | translate }}</p>
      }
      <base-data-table rowKey="source" testId="rc-now" [columns]="nowColumns()" [rows]="sources.value()" [error]="sources.error()"
                       [label]="'ops.recovery.now' | translate" [emptyHeading]="'ops.recovery.unprotected' | translate" (retry)="reload()" />

      <h2>{{ 'ops.recovery.promised' | translate }}</h2>
      <base-data-table testId="rc-targets" [columns]="targetColumns()" [rows]="targets.value()" [error]="targets.error()"
                       [label]="'ops.recovery.promised' | translate" [emptyHeading]="'ops.recovery.noTargets' | translate" (retry)="reload()" />

      <base-modal testId="rc-dialog" [open]="declaring()" [heading]="'ops.recovery.declare' | translate" [lead]="'ops.recovery.declareText' | translate" (closed)="declaring.set(false)">
        <form id="disaster-form" class="field-stack" (submit)="$event.preventDefault(); declare()">
          <label class="field"><span>{{ 'ops.recovery.scenario' | translate }}</span>
            <select data-testid="rc-scenario" (change)="scenario.set($any($event.target).value)">
              @for (one of scenarios; track one) { <option [value]="one" [selected]="one === scenario()">{{ 'ops.recovery.scenarios.' + one | translate }}</option> }
            </select></label>
          <label class="field"><span>{{ 'ops.recovery.summary' | translate }}</span>
            <textarea rows="4" dir="auto" required maxlength="4000" data-testid="rc-summary" [value]="summary()" (input)="summary.set($any($event.target).value)"></textarea></label>
          @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert" data-testid="rc-form-error"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        </form>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="declaring.set(false)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="disaster-form" class="btn btn-danger-fill" data-testid="rc-declare-submit" [disabled]="busy()">{{ 'ops.recovery.declareSubmit' | translate }}</button>
        </ng-container>
      </base-modal>
    </section>
  `,
})
export class RecoveryComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly config = inject(ATTOME_CONFIG);

  protected readonly scenarios = SCENARIOS;
  protected readonly runbooks = RUNBOOKS;
  private readonly turn = signal(0);
  private readonly asked = () => this.turn() + 1;
  protected readonly targets = answerTo(this.asked, () => this.sdk.get<Page<RecoveryTarget>>('/api/v1/ops/recovery-targets').pipe(map(page => page.items)));
  protected readonly sources = answerTo(this.asked, () => this.sdk.get<Page<RpoSource>>('/api/v1/ops/rpo').pipe(map(page => page.items)));
  protected readonly disasters = answerTo(this.asked, () => this.sdk.get<Page<Disaster>>('/api/v1/ops/disasters').pipe(map(page => page.items)));
  /** No backup, archive or second server holds a copy of the data. */
  protected readonly unprotected = computed(() => {
    const sources = this.sources.value();
    return !!sources?.length && sources.every(source => source.status === 'off');
  });

  protected readonly mayDeclare = signal(false);
  protected readonly declaring = signal(false);
  protected readonly scenario = signal<string>('site_loss');
  protected readonly summary = signal('');
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected readonly nowColumns = computed<DataColumn<RpoSource>[]>(() => {
    const say = (key: string) => this.lang.translate(`ops.recovery.${key}`);
    return [
      { key: 'source', label: say('copy'), value: one => say(`sources.${one.source}`), note: one => say(`copies.${one.source}`) },
      { key: 'status', label: say('state'), kind: 'status', value: one => say(`status.${one.status}`), tone: one => TONES[one.status] },
      { key: 'value_seconds', label: say('wouldLose'), kind: 'number', written: one => timeWords(one.value_seconds, this.format) },
      { key: 'target_seconds', label: say('allowed'), kind: 'number', written: one => timeWords(one.target_seconds, this.format) },
    ];
  });

  protected readonly targetColumns = computed<DataColumn<RecoveryTarget>[]>(() => {
    const say = (key: string, values?: Record<string, string>) => this.lang.translate(`ops.recovery.${key}`, values);
    return [
      { key: 'scenario', label: say('scenario'), value: one => say(`scenarios.${one.scenario}`), note: one => say(`means.${one.scenario}`) },
      { key: 'rpo_seconds', label: say('mayLose'), kind: 'number', written: one => timeWords(one.rpo_seconds, this.format) },
      { key: 'rto_seconds', label: say('backWithin'), kind: 'number', written: one => timeWords(one.rto_seconds, this.format) },
      { key: 'proven', label: say('proof'), kind: 'status', value: one => say(one.proven ? 'proven' : 'notProven'), tone: one => one.proven ? 'good' : 'warning' },
      { key: 'proven_on', label: say('lastDrill'), kind: 'day',
        note: one => one.measured_rto_seconds === null ? null : say('measured', { time: timeWords(one.measured_rto_seconds, this.format) }) },
    ];
  });

  constructor() {
    const access = inject(AccessService);
    access.ready().subscribe(() => this.mayDeclare.set(access.hasPrivilege('ops.dr.declare')));
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected runbookUrl(lang: string, format: string): string {
    return `${this.config.apiUrl}/api/v1/ops/dr-runbook?${new URLSearchParams({ lang, format })}`;
  }

  protected begin(): void {
    this.summary.set('');
    this.failed.set(null);
    this.declaring.set(true);
  }

  protected declare(): void {
    const summary = this.summary().trim();
    if (!summary) {
      this.failed.set(this.lang.translate('ops.recovery.summaryRequired'));
      return;
    }
    this.busy.set(true);
    this.failed.set(null);
    this.sdk.post<Disaster>('/api/v1/ops/disasters', { body: { scenario: this.scenario(), summary } }).subscribe({
      next: () => {
        this.busy.set(false);
        this.declaring.set(false);
        this.reload();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.failed.set(this.lang.errorText(e));
      },
    });
  }
}
