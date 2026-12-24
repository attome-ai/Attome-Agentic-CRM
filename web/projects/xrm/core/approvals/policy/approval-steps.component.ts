import { ChangeDetectionStrategy, Component, model } from '@angular/core';
import { TranslatePipe } from '@attome/base';

import type { ApprovalStep, OnTimeout, StepMode } from '../services/approvals-admin.service';
import { ApproversComponent } from './approvers.component';

/** The minutes in each unit a time limit is given in, the largest first. */
const UNITS = { days: 1440, hours: 60, minutes: 1 } as const;
type Unit = keyof typeof UNITS;

/** One step as the form holds it. */
export interface StepDraft {
  /** The step as it was stored, so what the form does not show is kept. */
  stored: ApprovalStep | null;
  approvers: readonly string[];
  mode: StepMode;
  /** How many have to approve, with the mode `nof_m`. */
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
    threshold: draft.mode === 'nof_m' ? draft.threshold : null,
    approvers: [...draft.approvers],
    sla_minutes: draft.time ? Math.round(draft.time * UNITS[draft.unit]) : null,
    on_timeout: draft.onTimeout,
  };
}

/** What the steps still need, as the key of the text that asks for it. Pure. */
export function missingIn(steps: readonly StepDraft[]): 'needsWho' | 'needsCount' | null {
  if (steps.some(step => !step.approvers.length)) return 'needsWho';
  if (steps.some(step => step.mode === 'nof_m' && !(step.threshold >= 1))) return 'needsCount';
  return null;
}

/** The steps of an approval, one after the other: who approves, how many of them, and what happens when nobody decides in time. */
@Component({
  selector: 'xrm-approval-steps',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ApproversComponent, TranslatePipe],
  template: `
    @for (step of steps(); track $index; let i = $index) {
      <fieldset class="card">
        <legend>{{ 'approvalPolicies.step' | translate: { step: i + 1 } }}</legend>
        <div class="field">
          <span>{{ 'approvalPolicies.who' | translate }}</span>
          <xrm-approvers [tokens]="step.approvers" (tokensChange)="change(i, { approvers: $event })" [testId]="'policy-approver-' + i" />
        </div>
        <div class="form-row-2">
          <label class="field">
            <span>{{ 'approvalPolicies.howMany' | translate }}</span>
            <select [value]="step.mode" (change)="change(i, { mode: $any($event.target).value })">
              @for (mode of modes; track mode) { <option [value]="mode" [selected]="mode === step.mode">{{ 'approvalPolicies.mode.' + mode | translate }}</option> }
            </select>
          </label>
          @if (step.mode === 'nof_m') {
            <label class="field">
              <span>{{ 'approvalPolicies.atLeast' | translate }}</span>
              <input type="number" min="1" [value]="step.threshold" (input)="change(i, { threshold: $any($event.target).valueAsNumber })" />
            </label>
          }
        </div>
        <div class="form-row-2">
          <label class="field">
            <span>{{ 'approvalPolicies.time' | translate }}</span>
            <span class="btn-row-inline">
              <input type="number" min="1" [value]="step.time ?? ''" [placeholder]="'approvalPolicies.noLimit' | translate" (input)="change(i, { time: $any($event.target).valueAsNumber })" />
              <select [attr.aria-label]="'approvalPolicies.unit' | translate" [value]="step.unit" (change)="change(i, { unit: $any($event.target).value })">
                @for (unit of units; track unit) { <option [value]="unit" [selected]="unit === step.unit">{{ 'approvalPolicies.units.' + unit | translate }}</option> }
              </select>
            </span>
          </label>
          @if (step.time) {
            <label class="field">
              <span>{{ 'approvalPolicies.late' | translate }}</span>
              <select [value]="step.onTimeout" (change)="change(i, { onTimeout: $any($event.target).value })">
                @for (way of ways; track way) { <option [value]="way" [selected]="way === step.onTimeout">{{ 'approvalPolicies.timeout.' + way | translate }}</option> }
              </select>
            </label>
          }
        </div>
        @if (steps().length > 1) {
          <button type="button" class="btn-link" (click)="removeStep(i)">{{ 'approvalPolicies.removeStep' | translate }}</button>
        }
      </fieldset>
    }
    <button type="button" class="btn" (click)="addStep()"><i class="las la-plus" aria-hidden="true"></i>{{ 'approvalPolicies.addStep' | translate }}</button>
  `,
  styles: `
    :host { display: grid; gap: 1rem; justify-items: start; }
    fieldset { display: grid; gap: .75rem; inline-size: 100%; margin: 0; }
  `,
})
export class ApprovalStepsComponent {
  readonly steps = model<readonly StepDraft[]>([draftOf(null)]);

  protected readonly modes: readonly StepMode[] = ['any', 'all', 'nof_m'];
  protected readonly units: readonly Unit[] = ['minutes', 'hours', 'days'];
  protected readonly ways: readonly OnTimeout[] = ['escalate', 'auto_approve', 'auto_reject'];

  change(index: number, part: Partial<StepDraft>): void {
    const next = 'time' in part && !((part.time ?? 0) > 0) ? { ...part, time: null } : part;
    this.steps.update(steps => steps.map((step, i) => i === index ? { ...step, ...next } : step));
  }

  protected addStep(): void { this.steps.update(steps => [...steps, draftOf(null)]); }
  protected removeStep(index: number): void { this.steps.update(steps => steps.filter((_, i) => i !== index)); }
}
