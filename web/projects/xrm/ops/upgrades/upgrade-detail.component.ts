import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { StatusComponent, type Tone } from '@attome/base/ui';

import { checkName, timeWords } from '../words';

/** `attome_ops::upgrade_check::Finding`. */
export interface UpgradeFinding {
  check: string;
  verdict: 'pass' | 'warn' | 'fail';
  detail: string;
}

/** `attome_ops::release_manifest::Impact`: what a release changes for one module. */
export interface UpgradeImpact {
  module: string;
  en: string;
  ar: string;
}

/**
 * The upgrade rehearsal's result (AB8-T4), when `upgrade rehearse` recorded
 * one into the check report. Every part is optional: a report written before
 * the rehearsal existed has none.
 */
export interface UpgradeRehearsal {
  schema_changes?: string[];
  conflicts?: { kind?: string; object?: string; detail?: string }[];
  customer_tests?: { passed?: number; failed?: number; failures?: string[] };
  old_binary?: { ok: boolean; detail?: string };
}

/**
 * `ops_upgrade.check_report`: the pre-upgrade check's report
 * (`attome_ops::upgrade_check::Report`) as `attome upgrade apply` stores it,
 * with the previous binary, the release's impact items (AB8-T8) and the
 * contract steps done.
 */
export interface UpgradeCheckReport {
  from_version?: string;
  to_version?: string;
  requires_pause?: boolean;
  pause_estimate_seconds?: number | null;
  findings?: UpgradeFinding[];
  previous_binary?: string;
  impact?: UpgradeImpact[];
  rehearsal?: UpgradeRehearsal;
  contract_done?: string[];
}

/** `attome_ops::upgrades::Upgrade`. */
export interface Upgrade {
  id: string;
  from_version: string | null;
  to_version: string | null;
  started_by: string | null;
  started_at: string | null;
  finished_at: string | null;
  status: 'started' | 'verified' | 'failed' | 'rolled_back';
  safety_point: string | null;
  check_report: UpgradeCheckReport | null;
  verification_evidence_id: string | null;
  contract_applied_at: string | null;
  row_version: number;
}

/** What the rollback can still do for an upgrade. */
export type RollbackState = 'done' | 'closed' | 'open' | 'none';

/**
 * Rolled back already; closed once the contract step removed the old schema
 * (the old binary can no longer run on it); open while the previous binary
 * is recorded; else none.
 */
export function rollbackState(upgrade: Upgrade): RollbackState {
  if (upgrade.status === 'rolled_back') return 'done';
  if (upgrade.contract_applied_at) return 'closed';
  if (upgrade.check_report?.previous_binary) return 'open';
  return 'none';
}

/**
 * The impact items of the modules switched on, in the given language
 * (`ar`, else English). A module named `platform` (or with no name) applies
 * to every deployment and is always kept.
 */
export function activeImpact(
  items: readonly UpgradeImpact[] | undefined,
  enabledModules: ReadonlySet<string>,
  lang: string,
): { module: string; text: string }[] {
  return (items ?? [])
    .filter(i => !i.module || i.module === 'platform' || enabledModules.has(i.module))
    .map(i => ({ module: i.module, text: (lang === 'ar' ? i.ar : i.en) || i.en || i.ar }));
}

const VERDICTS: Record<UpgradeFinding['verdict'], Tone> = { pass: 'good', warn: 'warning', fail: 'danger' };

/**
 * AB8-T8: one upgrade: when it ran, whether it can still be taken back, what
 * changed for the modules in use here, the checks before it and what the
 * rehearsal on a copy found.
 */
@Component({
  selector: 'attome-ops-upgrade-detail',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, StatusComponent, TranslatePipe],
  host: { class: 'field-stack' },
  template: `
    @let one = upgrade();
    <dl class="facts">
      @for (fact of facts(); track fact.key) { <dt>{{ 'ops.upgrades.' + fact.key | translate }}</dt><dd [attr.data-testid]="'ud-' + fact.key" [attr.dir]="fact.code ? 'ltr' : null">{{ fact.text }}</dd> }
    </dl>
    @if (one.verification_evidence_id) {
      <p><a [routerLink]="['/xrm/ops/drills', one.verification_evidence_id]" data-testid="ud-evidence">{{ 'ops.upgrades.openEvidence' | translate }}</a></p>
    }

    <h3>{{ 'ops.upgrades.forYou' | translate }}</h3>
    @if (impact().length) {
      <ul data-testid="ud-impact">
        @for (item of impact(); track $index) { <li data-testid="ud-impact-item"><strong>{{ item.name }}</strong>: {{ item.text }}</li> }
      </ul>
    } @else { <p class="muted">{{ 'ops.upgrades.noImpact' | translate }}</p> }

    <h3>{{ 'ops.upgrades.checks' | translate }}</h3>
    @if (findings().length) {
      <ul class="row-list">
        @for (finding of findings(); track finding.check) {
          <li data-testid="ud-finding"><span class="row-text">{{ finding.name }}@if (finding.detail) { <span class="row-note">{{ finding.detail }}</span> }</span>
            <base-status [label]="'ops.upgrades.verdict.' + finding.verdict | translate" [tone]="verdicts[finding.verdict]" /></li>
        }
      </ul>
    } @else { <p class="muted">{{ 'ops.upgrades.noChecks' | translate }}</p> }

    <h3>{{ 'ops.upgrades.rehearsal' | translate }}</h3>
    @if (rehearsal(); as found) {
      <ul class="row-list">
        @if (found.old_binary; as old) {
          <li data-testid="ud-old-binary" [attr.data-ok]="old.ok"><span class="row-text">{{ 'ops.upgrades.oldBinary' | translate }}@if (old.detail) { <span class="row-note">{{ old.detail }}</span> }</span>
            <base-status [label]="'ops.upgrades.verdict.' + (old.ok ? 'pass' : 'fail') | translate" [tone]="old.ok ? 'good' : 'danger'" /></li>
        }
        @if (found.customer_tests; as tests) {
          <li data-testid="ud-customer-tests"><span class="row-text">{{ 'ops.upgrades.customerTests' | translate }}@if (tests.failures?.length) { <span class="row-note" dir="ltr">{{ tests.failures?.join(', ') }}</span> }</span>
            <base-status [label]="'ops.upgrades.testsPassed' | translate: { n: format.number(tests.passed ?? 0), all: format.number((tests.passed ?? 0) + (tests.failed ?? 0)) }" [tone]="tests.failed ? 'danger' : 'good'" /></li>
        }
      </ul>
      @if (found.conflicts?.length) {
        <h4>{{ 'ops.upgrades.conflicts' | translate }}</h4>
        <ul data-testid="ud-conflicts">
          @for (conflict of found.conflicts; track $index) { <li><code dir="ltr">{{ conflict.object ?? conflict.kind }}</code>@if (conflict.detail) {: {{ conflict.detail }}}</li> }
        </ul>
      }
      @if (found.schema_changes?.length) {
        <details>
          <summary>{{ 'ops.upgrades.schemaChanges' | translate: { count: found.schema_changes?.length, n: format.number(found.schema_changes?.length) } }}</summary>
          <ul>@for (change of found.schema_changes; track $index) { <li><code dir="ltr">{{ change }}</code></li> }</ul>
        </details>
      }
    } @else { <p class="muted">{{ 'ops.upgrades.noRehearsal' | translate }}</p> }
  `,
  styles: 'p, ul { margin: 0; }',
})
export class UpgradeDetailComponent {
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  readonly upgrade = input.required<Upgrade>();
  /** The modules switched on here. */
  readonly enabledModules = input<ReadonlySet<string>>(new Set());

  protected readonly verdicts = VERDICTS;
  protected readonly facts = computed(() => {
    const one = this.upgrade();
    const took = one.started_at && one.finished_at ? (Date.parse(one.finished_at) - Date.parse(one.started_at)) / 1000 : null;
    return [
      { key: 'started', text: this.format.moment(one.started_at) },
      { key: 'took', text: timeWords(took, this.format) },
      { key: 'rollback', text: this.lang.translate(`ops.upgrades.rollbackState.${rollbackState(one)}`) },
      { key: 'safetyPoint', text: one.safety_point ?? '', code: true },
    ].filter(fact => fact.text);
  });
  protected readonly findings = computed(() =>
    (this.upgrade().check_report?.findings ?? []).map(finding => ({ ...finding, name: checkName(finding.check, this.lang) })));
  protected readonly rehearsal = computed(() => this.upgrade().check_report?.rehearsal ?? null);
  protected readonly impact = computed(() =>
    activeImpact(this.upgrade().check_report?.impact, this.enabledModules(), this.lang.current()).map(item => ({ text: item.text, name: this.moduleName(item.module) })));

  private moduleName(module: string): string {
    const key = module && module !== 'platform' ? `moduleName.${module}` : 'ops.upgrades.platform';
    const words = this.lang.translate(key);
    return words === key ? module : words;
  }
}
