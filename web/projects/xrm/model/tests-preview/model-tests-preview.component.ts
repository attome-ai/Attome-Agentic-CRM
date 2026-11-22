import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ApiError, TranslatePipe } from '@attome/base';

import { ImpactReport, ModelService, QualityReport } from '../model.service';

/**
 * T7-T2, T1-T4 — the quality report of a metadata object's publish, run on
 * demand before publishing (`POST /api/v1/admin/model/{kind}/{id}/validate`
 * with `run_tests`): the customer tests it can affect, and a form's or
 * page's accessibility and performance findings. A failing blocking test
 * stops the publish while the deployment requires tests to pass; the
 * findings stop it when `model.publish.quality_gate` is `block`.
 *
 * AD8-T1: the same run reads the publish impact report
 * (`GET .../impact`) and shows it first: how many changes the draft makes,
 * the checks it fails, how many objects read it, the entities and flows its
 * customer tests watch, what refuses the publish, and whether it changes
 * access.
 */
@Component({
  selector: 'xrm-model-tests-preview',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  styles: [`
    :host { display: block; }
    .mtp { display: flex; flex-direction: column; gap: .25rem; font-size: .875rem; }
    .mtp ul { margin: 0; padding-inline-start: 1rem; }
    .mtp-pass { color: var(--color-success); }
    .mtp-fail { color: var(--color-danger); }
    .mtp-muted { color: var(--color-text-secondary); }
  `],
  template: `
    <div class="mtp" data-testid="model-tests-preview">
      <div>
        <button type="button" data-testid="mtp-run" [disabled]="busy()" (click)="run()">
          {{ 'modelTests.run' | translate }}
        </button>
      </div>
      @if (error(); as e) { <p class="mtp-fail" role="alert">{{ e }}</p> }
      @if (impact(); as i) {
        <div data-testid="mtp-impact" role="status">
          <strong>{{ 'modelTests.impact' | translate }}</strong>
          @if (!i.has_draft) {
            <p class="mtp-muted">{{ 'modelTests.impactNoDraft' | translate }}</p>
          } @else {
            <ul>
              <li>{{ 'modelTests.impactChanges' | translate: { count: i.changes.length } }}</li>
              <li>{{ 'modelTests.impactDependents' | translate: { count: i.dependents_total } }}</li>
              @if (i.affected_entities.length) {
                <li dir="auto">{{ 'modelTests.impactEntities' | translate }} {{ i.affected_entities.join(', ') }}</li>
              }
              @if (i.affected_flows.length) {
                <li dir="auto">{{ 'modelTests.impactFlows' | translate }} {{ i.affected_flows.join(', ') }}</li>
              }
              @if (i.security_change) {
                <li class="mtp-fail" data-testid="mtp-security">{{ 'modelTests.impactSecurity' | translate }}</li>
              }
            </ul>
            @if (i.issues.length) {
              <div data-testid="mtp-issues">
                <span class="mtp-fail">{{ 'modelTests.impactIssues' | translate }}</span>
                <ul>@for (issue of i.issues; track $index) { <li dir="auto">{{ issue.path }}: {{ issue.message }}</li> }</ul>
              </div>
            }
            @if (i.blocked.length) {
              <div data-testid="mtp-blocked">
                <span class="mtp-fail">{{ 'modelTests.impactBlocked' | translate }}</span>
                <ul>@for (b of i.blocked; track $index) { <li dir="auto">{{ b }}</li> }</ul>
              </div>
            }
            @if (i.warnings.length) {
              <ul class="mtp-muted">@for (w of i.warnings; track $index) { <li dir="auto">{{ w }}</li> }</ul>
            }
          }
        </div>
      }
      @if (report(); as q) {
        @if (q.warnings.length || q.performance.length) {
          <p data-testid="mtp-gate" [class.mtp-fail]="q.quality_gate === 'block'" [class.mtp-muted]="q.quality_gate !== 'block'">
            {{ (q.quality_gate === 'block' ? 'modelTests.gateBlock' : 'modelTests.gateWarn') | translate }}
          </p>
        }
        @if (q.warnings.length) {
          <div data-testid="mtp-a11y">
            <strong>{{ 'modelTests.accessibility' | translate }}</strong>
            <ul>@for (w of q.warnings; track $index) { <li dir="auto">{{ w }}</li> }</ul>
          </div>
        }
        @if (q.performance.length) {
          <div data-testid="mtp-perf">
            <strong>{{ 'modelTests.performance' | translate }}</strong>
            <ul>@for (w of q.performance; track $index) { <li dir="auto">{{ w }}</li> }</ul>
          </div>
        }
      }
      @if (results(); as rs) {
        @if (rs.length === 0) {
          <p class="mtp-muted" role="status">{{ 'modelTests.none' | translate }}</p>
        } @else {
          <ul data-testid="mtp-results" role="status">
            @for (r of rs; track r.id) {
              <li [class.mtp-pass]="r.passed" [class.mtp-fail]="!r.passed">
                {{ r.name }} — {{ (r.passed ? 'modelTests.passed' : 'modelTests.failed') | translate }}
                @if (r.blocking) { <span class="mtp-muted">({{ 'modelTests.blocking' | translate }})</span> }
                @for (f of r.failures; track $index) { <div dir="auto">{{ f }}</div> }
              </li>
            }
          </ul>
        }
      }
    </div>
  `,
})
export class ModelTestsPreviewComponent {
  private readonly model = inject(ModelService);

  readonly kind = input.required<string>();
  readonly objectId = input.required<string>();
  /** The document as it would be published. */
  readonly doc = input<unknown>(null);

  readonly report = signal<QualityReport | null>(null);
  readonly impact = signal<ImpactReport | null>(null);
  readonly results = computed(() => this.report()?.tests ?? null);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  private pending = 0;

  run(): void {
    this.busy.set(true);
    this.error.set(null);
    this.pending = 2;
    const done = (): void => {
      this.pending -= 1;
      if (this.pending === 0) {
        this.busy.set(false);
      }
    };
    const failed = (e: ApiError): void => { this.error.set(e.message); done(); };
    this.model.impact(this.kind(), this.objectId()).subscribe({
      next: impact => { this.impact.set(impact); done(); },
      error: failed,
    });
    this.model.previewQuality(this.kind(), this.objectId(), this.doc()).subscribe({
      next: report => { this.report.set(report); done(); },
      error: failed,
    });
  }
}
