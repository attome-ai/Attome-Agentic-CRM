import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, TranslatePipe, inRow } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import {
  CellDirective, ComboComponent, ComboOption, DataColumn, DataTableComponent, MenuComponent, ModalComponent, PageHeaderComponent,
  RowActionsDirective,
} from '@attome/base/ui';
import { APPROVAL_KINDS, ApprovalWords, RecordNames } from '@attome/xrm/core/shipped-names';
import { Observable } from 'rxjs';
import { ApprovalPolicy, ApprovalsAdminService } from '../../../services/approvals-admin.service';
import { ApprovalStepsComponent, type StepDraft, draftOf, missingIn, stepOf } from '../../approval-steps.component';
import { approverName } from '../../approvers.component';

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
    ApprovalStepsComponent, CellDirective, ComboComponent, DataTableComponent, MenuComponent, ModalComponent, PageHeaderComponent, RouterLink,
    RowActionsDirective, TranslatePipe,
  ],
  templateUrl: './approval-policy-list.component.html',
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
  readonly steps = signal<readonly StepDraft[]>([draftOf(null)]);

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
      .map(step => inRow(step.approvers.map(token => approverName(token, this.names, this.lang)), this.lang))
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

  save(): void {
    if (this.saving()) return;
    const missing = this.missing();
    this.problem.set(missing ? this.lang.translate(`approvalPolicies.${missing}`) : '');
    if (missing) return;
    const action = this.action() ?? '';
    const body = {
      name: this.name().trim() || this.words.of(action),
      is_active: this.active(),
      // An empty one takes the old one away; `null` would leave it.
      condition: this.condition().trim(),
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
    return missingIn(this.steps());
  }

  private act(request: Observable<unknown>): void {
    this.failed.set('');
    request.subscribe({
      next: () => this.load(),
      error: (e: ApiError) => this.failed.set(this.lang.errorText(e)),
    });
  }
}
