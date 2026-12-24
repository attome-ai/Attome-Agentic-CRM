import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { DayPipe, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MessageComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { checkName, timeWords } from '../words';

/** One check of `attome_ops::evidence::Evidence`. */
export interface DrillCheck {
  name: string;
  result: 'pass' | 'fail' | 'skipped';
  detail: string | null;
}

/** `attome_ops::evidence::SignedEvidence`, without the `extra` map. */
export interface SignedDrillEvidence {
  key_id: string;
  signature: string;
  evidence: {
    kind: string;
    drill_id: string;
    started_at: string;
    finished_at: string;
    platform_version: string;
    image_digest: string | null;
    rpo_seconds: number | null;
    rto_seconds: number | null;
    data_size_bytes: number | null;
    restore_ok: boolean;
    provenance_ok: boolean;
    overall_ok: boolean;
    checks: DrillCheck[];
  };
}

const TONES = { pass: 'good', fail: 'danger', skipped: 'neutral' } as const;

/**
 * AB4-T11: one drill: what was checked and how it went, how long it took, and
 * the key that signed the result. The signature was checked when the result
 * came in.
 */
@Component({
  selector: 'attome-ops-drill-detail',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, DayPipe, MessageComponent, PageHeaderComponent, StatusComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      @if (drill.value()?.evidence; as run) {
        <base-page-header [heading]="'ops.drills.one' | translate: { name: ('ops.drills.kind.' + run.kind | translate), day: (run.finished_at | day) }"
                          [crumb]="'ops.drills.title' | translate" crumbLink="/xrm/ops/drills">
          <base-status titleNote data-testid="dd-result" [label]="(run.overall_ok ? 'ops.drills.passed' : 'ops.drills.failed') | translate" [tone]="run.overall_ok ? 'good' : 'danger'" />
        </base-page-header>
        <dl class="facts card">
          @for (fact of facts(); track fact.key) { <dt>{{ 'ops.drills.' + fact.key | translate }}</dt><dd [attr.dir]="fact.code ? 'ltr' : null">{{ fact.text }}</dd> }
        </dl>
        <h2>{{ 'ops.drills.checked' | translate }}</h2>
        <base-data-table rowKey="name" testId="dd-checks" [columns]="columns()" [rows]="run.checks" [searchFrom]="1000"
                         [label]="'ops.drills.checked' | translate" [emptyHeading]="'ops.drills.noChecks' | translate" />
        <p class="muted">{{ 'ops.drills.signatureNote' | translate: { key: drill.value()?.key_id } }}</p>
      } @else {
        <base-page-header [heading]="'ops.drills.title' | translate" [crumb]="'ops.drills.title' | translate" crumbLink="/xrm/ops/drills" />
        @if (drill.problem()) { <base-message kind="error" [text]="drill.error()" (retry)="turn.set(turn() + 1)" /> } @else { <base-message kind="loading" /> }
      }
    </section>
  `,
})
export class DrillDetailComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  readonly id = input.required<string>();
  protected readonly turn = signal(0);
  protected readonly drill = answerTo(() => ({ id: this.id(), turn: this.turn() }), ({ id }) =>
    this.sdk.get<SignedDrillEvidence>(`/api/v1/ops/drills/${encodeURIComponent(id)}`));

  protected readonly facts = computed(() => {
    const run = this.drill.value()?.evidence;
    if (!run) return [];
    const took = (Date.parse(run.finished_at) - Date.parse(run.started_at)) / 1000;
    return [
      { key: 'started', text: this.format.moment(run.started_at) },
      { key: 'took', text: timeWords(took, this.format) },
      { key: 'lost', text: timeWords(run.rpo_seconds, this.format) },
      { key: 'back', text: timeWords(run.rto_seconds, this.format) },
      { key: 'size', text: this.format.bytes(run.data_size_bytes) },
      { key: 'version', text: run.platform_version, code: true },
    ].filter(fact => fact.text);
  });

  protected readonly columns = computed<DataColumn<DrillCheck>[]>(() => {
    const say = (key: string) => this.lang.translate(`ops.drills.${key}`);
    return [
      { key: 'name', label: say('checkLabel'), value: check => checkName(check.name, this.lang) },
      { key: 'result', label: say('result'), kind: 'status', value: check => say(`check.${check.result}`), tone: check => TONES[check.result] },
      { key: 'detail', label: say('detail') },
    ];
  });
}
