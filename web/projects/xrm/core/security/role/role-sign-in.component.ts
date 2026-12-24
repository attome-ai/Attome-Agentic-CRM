import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { LangService, TranslatePipe, UnsavedWork } from '@attome/base';
import { MessageComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { MFA_FACTORS, MFA_MODES, type RoleAuthPolicy, SecurityAdminService, WEAK_MFA_FACTORS } from '../security-admin.service';

/** How people with a role sign in: with what, and whether a second step is needed. */
@Component({
  selector: 'xrm-role-sign-in',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, OutcomeComponent, TranslatePipe],
  template: `
    <base-outcome [work]="work" />
    @if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
    @else if (draft(); as now) {
      <form class="card field-stack" (submit)="$event.preventDefault(); save()">
        <label class="field"><span>{{ 'roleForm.mfa.mode' | translate }}</span>
          <select data-testid="mfa-mode" (change)="patch({ mfa_mode: $any($event.target).value })">
            @for (mode of modes; track mode) { <option [value]="mode" [selected]="now.mfa_mode === mode">{{ 'roleForm.mfa.modes.' + mode | translate }}</option> }
          </select>
          @if (now.is_admin_role) { <span class="hint" data-admin-hint>{{ 'roleForm.mfa.adminHint' | translate }}</span> }</label>
        <fieldset class="bare field-stack"><legend>{{ 'roleForm.mfa.factors' | translate }}</legend>
          @for (factor of factors; track factor) {
            <label class="checkbox-row" [attr.data-factor]="factor"><input type="checkbox" [checked]="now.mfa_factors.includes(factor)" [disabled]="barred(factor)" (change)="turnFactor(factor, $any($event.target).checked)" />
              <span>{{ 'roleForm.mfa.factor.' + factor | translate }}@if (weak(factor)) {&ngsp;<span class="hint">{{ 'roleForm.mfa.weak' | translate }}</span> }</span></label>
          }
        </fieldset>
        <div class="form-row-2">
          <label class="field"><span>{{ 'roleForm.mfa.graceDays' | translate }}</span><input type="number" min="0" max="90" required data-grace [value]="now.mfa_grace_days" (input)="patch({ mfa_grace_days: +$any($event.target).value })" /></label>
          <label class="field"><span>{{ 'roleForm.mfa.rememberDays' | translate }}</span><input type="number" min="0" max="365" required data-remember [value]="now.remember_device_days" (input)="patch({ remember_device_days: +$any($event.target).value })" />
            <span class="hint">{{ 'roleForm.mfa.rememberHint' | translate }}</span></label>
        </div>
        <label class="checkbox-row"><input type="checkbox" data-phishing [checked]="now.phishing_resistant_only" (change)="patch({ phishing_resistant_only: $any($event.target).checked })" />{{ 'roleForm.mfa.phishingOnly' | translate }}</label>
        <label class="checkbox-row"><input type="checkbox" data-testid="mfa-passkey-sign-in" [checked]="now.passkey_sign_in" (change)="patch({ passkey_sign_in: $any($event.target).checked })" />{{ 'roleForm.mfa.passkeySignIn' | translate }}</label>
        <label class="checkbox-row"><input type="checkbox" data-sso [checked]="now.sso_only" (change)="patch({ sso_only: $any($event.target).checked })" />{{ 'roleForm.mfa.ssoOnly' | translate }}</label>
        <div class="btn-row"><button type="submit" class="btn btn-primary" data-testid="mfa-save" [disabled]="work.busy() || !dirty()">{{ 'roleForm.mfa.save' | translate }}</button></div>
      </form>
    } @else { <base-message kind="loading" /> }
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class RoleSignInComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly lang = inject(LangService);

  readonly role = input.required<string>();

  protected readonly modes = MFA_MODES;
  protected readonly factors = MFA_FACTORS;
  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ role: this.role(), turn: this.turn() }), ({ role }) => this.service.getRoleAuthPolicy(role));
  /** What stands in the form; a code that is sent never counts for an administrator. */
  private readonly kept = computed(() => { const policy = this.found.value(); return policy ? { ...policy, mfa_factors: policy.mfa_factors.filter(one => !policy.is_admin_role || !WEAK_MFA_FACTORS.includes(one)) } : null; });
  protected readonly draft = linkedSignal<RoleAuthPolicy | null>(() => this.kept());
  protected readonly dirty = computed(() => JSON.stringify(this.draft()) !== JSON.stringify(this.kept()));
  protected readonly work = pageWork(() => this.turn.update(turn => turn + 1));

  constructor() { inject(UnsavedWork).watch(() => this.dirty()); }

  protected weak(factor: string): boolean { return WEAK_MFA_FACTORS.includes(factor); }
  protected barred(factor: string): boolean { return this.draft()?.is_admin_role === true && this.weak(factor); }
  protected patch(change: Partial<RoleAuthPolicy>): void { this.draft.update(draft => (draft ? { ...draft, ...change } : draft)); }
  protected turnFactor(factor: string, on: boolean): void {
    const chosen = this.draft()?.mfa_factors ?? [];
    this.patch({ mfa_factors: MFA_FACTORS.filter(one => (one === factor ? on : chosen.includes(one))) });
  }

  protected async save(): Promise<void> {
    const draft = this.draft();
    if (!draft) return;
    this.work.clear();
    if (!draft.mfa_factors.length) { this.work.failed.set(this.lang.translate('roleForm.mfa.noFactor')); return; }
    const { sso_only, mfa_mode, mfa_factors, mfa_grace_days, remember_device_days, phishing_resistant_only, passkey_sign_in } = draft;
    await this.work.run(this.service.updateRoleAuthPolicy(this.role(), { sso_only, mfa_mode, mfa_factors, mfa_grace_days, remember_device_days, phishing_resistant_only, passkey_sign_in }), this.lang.translate('roleForm.mfa.saved'));
  }
}
