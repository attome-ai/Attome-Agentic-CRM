import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import {
  CellDirective, ComboComponent, ComboOption, DataColumn, DataTableComponent, MenuComponent, ModalComponent, PageHeaderComponent,
  RowActionsDirective,
} from '@attome/base/ui';
import { APPROVAL_KINDS, ApprovalWords, RecordNames } from '@attome/xrm/core/shipped-names';
import { Observable } from 'rxjs';
import { ApprovalPolicy, ApprovalStep, ApprovalsAdminService, OnTimeout, StepMode } from '../../../services/approvals-admin.service';
import { ApproversComponent, approverName } from '../../approvers.component';

/** The minutes in each unit a time limit is given in, the largest first. */
const UNITS = { days: 1440, hours: 60, minutes: 1 } as const;
type Unit = keyof typeof UNITS;

/** One step as the form holds it. */
export interface StepDraft {
  /** The step as it was stored, so what the form does not show is kept. */
  stored: ApprovalStep | null;
  approvers: readonly string[];
  mode: StepMode;
  /** How many have to approve, with the mode `n_of_m`. */
  threshold: number;
  /** The time to decide; none means no limit. */
  time: number | null;
  unit: Unit;
  onTimeout: OnTimeout;
}

/** A stored step as the form shows it; without one, an empty step. */
export function draftOf(step: ApprovalStep | null): StepDraft {
  const minutes = step?.sla_minutes ?? null;
  const unit = (Object.keys(UNITS) as Unit[]).find(one => minutes !== null && minutes % UNITS[one] === 0) ?? 'days';
  return {
    stored: step,
    approvers: step?.approvers ?? [],
    mode: step?.mode ?? 'any',
    threshold: step?.threshold ?? 2,
    time: minutes === null ? null : minutes / UNITS[unit],
    unit,
    onTimeout: step?.on_timeout ?? 'escalate',
  };
}

/** The step to store for a draft. */
export function stepOf(draft: StepDraft): ApprovalStep {
  return {
    ...draft.stored,
    mode: draft.mode,
    threshold: draft.mode === 'n_of_m' ? draft.threshold : null,
    approvers: [...draft.approvers],
    sla_minutes: draft.time ? Math.round(draft.time * UNITS[draft.unit]) : null,
    on_timeout: draft.onTimeout,
  };
}

/**
 * The rules that make something wait for an approval (D-421): what they
 * apply to, and the steps with who approves, how many of them, and what
 * happens when nobody decides in time.
 */
@Component({
  selector: 'xrm-approval-policy-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ApproversComponent, CellDirective, ComboComponent, DataTableComponent, MenuComponent, ModalComponent, PageHeaderComponent, RouterLink,
    RowActionsDirective, TranslatePipe,
  ],
  templateUrl: './approval-policy-list.component.html',
  styles: `
    .policy-step { display: grid; gap: .75rem; margin: 0; }
    .policy-step legend { padding-inline: .25rem; font-weight: 600; }
    .policy-add-step { justify-self: start; }
  `,
})
export class ApprovalPolicyListComponent implements OnInit {
  private readonly lang = inject(LangService);
  private readonly svc = inject(ApprovalsAdminService);
  private readonly dialogs = inject(DialogService);
  private readonly names = inject(RecordNames);
  readonly words = inject(ApprovalWords);

  readonly items = signal<ApprovalPolicy[]>([]);
  readonly loading = signal(true);
  /** Why the list could not be loaded. */
  readonly error = signal<string | null>(null);
  /** What went wrong with an action on a row. */
  readonly failed = signal('');
  /** What keeps the form from being saved. */
  readonly problem = signal('');
  readonly saving = signal(false);
  readonly formOpen = signal(false);
  readonly editing = signal<ApprovalPolicy | null>(null);

  readonly name = signal('');
  readonly action = signal<string | null>(null);
  readonly condition = signal('');
  readonly active = signal(true);
  readonly steps = signal<StepDraft[]>([draftOf(null)]);
  readonly modes: readonly StepMode[] = ['any', 'all', 'n_of_m'];
  readonly units: readonly Unit[] = ['minutes', 'hours', 'days'];
  readonly ways: readonly OnTimeout[] = ['escalate', 'auto_approve', 'auto_reject'];

  readonly columns = computed<DataColumn<ApprovalPolicy>[]>(() => {
    const t = (key: string) => this.lang.translate(`approvalPolicies.${key}`);
    return [
      { key: 'what', label: t('what'), value: row => this.words.of(row.action_type), note: row => row.name },
      { key: 'approvers', label: t('who'), value: row => this.summary(row), sortable: false, wideOnly: true },
      { key: 'state', label: t('state'), kind: 'status', value: row => t(row.is_active ? 'on' : 'off'), tone: row => row.is_active ? 'good' : 'neutral' },
      { key: 'updated_at', label: t('changed'), kind: 'day', wideOnly: true },
    ];
  });

  /** What can be made to wait, by name; a rule there already is one is left out. */
  readonly kinds = computed<ComboOption[]>(() => {
    const taken = new Set(this.items().map(item => item.action_type));
    return APPROVAL_KINDS
      .filter(kind => !taken.has(kind))
      .map(kind => ({ value: kind, label: this.words.of(kind) }))
      .sort((a, b) => a.label.localeCompare(b.label, this.lang.intlLocale()));
  });

  ngOnInit(): void { this.load(); }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.svc.listPolicies(1, 200).subscribe({
      next: page => { this.items.set(page.items); this.loading.set(false); },
      error: (e: ApiError) => { this.error.set(this.lang.errorText(e)); this.loading.set(false); },
    });
  }

  /** "Huda Salem, then everybody with the role Finance manager". */
  summary(policy: ApprovalPolicy): string {
    return policy.plan.steps
      .map(step => step.approvers.map(token => approverName(token, this.names, this.lang)).join(', '))
      .join(` ${this.lang.translate('approvalPolicies.then')} `);
  }

  edit(policy: ApprovalPolicy | null): void {
    this.editing.set(policy);
    this.name.set(policy?.name ?? '');
    this.action.set(policy?.action_type ?? null);
    this.condition.set(policy?.condition ?? '');
    this.active.set(policy?.is_active ?? true);
    this.steps.set(policy?.plan.steps.length ? policy.plan.steps.map(draftOf) : [draftOf(null)]);
    this.problem.set('');
    this.formOpen.set(true);
  }

  change(index: number, part: Partial<StepDraft>): void {
    if ('time' in part && !((part.time ?? 0) > 0)) part = { ...part, time: null };
    this.steps.update(steps => steps.map((step, i) => i === index ? { ...step, ...part } : step));
  }

  addStep(): void { this.steps.update(steps => [...steps, draftOf(null)]); }

  removeStep(index: number): void { this.steps.update(steps => steps.filter((_, i) => i !== index)); }

  save(): void {
    if (this.saving()) return;
    const missing = this.missing();
    this.problem.set(missing ? this.lang.translate(`approvalPolicies.${missing}`) : '');
    if (missing) return;
    const action = this.action() ?? '';
    const body = {
      name: this.name().trim() || this.words.of(action),
      is_active: this.active(),
      condition: this.condition().trim() || null,
      plan: { steps: this.steps().map(stepOf) },
    };
    const editing = this.editing();
    this.saving.set(true);
    const saved: Observable<ApprovalPolicy> = editing
      ? this.svc.updatePolicy(editing.id, { ...body, row_version: editing.row_version })
      : this.svc.createPolicy({ ...body, action_type: action });
    saved.subscribe({
      next: () => { this.saving.set(false); this.formOpen.set(false); this.load(); },
      error: (e: ApiError) => { this.saving.set(false); this.problem.set(this.lang.errorText(e)); },
    });
  }

  turn(policy: ApprovalPolicy): void {
    this.act(this.svc.updatePolicy(policy.id, { is_active: !policy.is_active, row_version: policy.row_version }));
  }

  async remove(policy: ApprovalPolicy): Promise<void> {
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('approvalPolicies.deleteHeading', { what: this.words.of(policy.action_type) }),
      message: this.lang.translate('approvalPolicies.deleteSure'),
      confirmText: this.lang.translate('approvalPolicies.delete'),
      variant: 'danger',
    });
    if (sure) this.act(this.svc.deletePolicy(policy.id));
  }

  /** What the form still needs, as the key of the text that asks for it. */
  private missing(): string | null {
    if (!this.action()) return 'needsWhat';
    const steps = this.steps();
    if (steps.some(step => !step.approvers.length)) return 'needsWho';
    if (steps.some(step => step.mode === 'n_of_m' && !(step.threshold >= 1))) return 'needsCount';
    return null;
  }

  private act(request: Observable<unknown>): void {
    this.failed.set('');
    request.subscribe({
      next: () => this.load(),
      error: (e: ApiError) => this.failed.set(this.lang.errorText(e)),
    });
  }
}
