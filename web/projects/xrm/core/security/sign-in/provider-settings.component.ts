import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output } from '@angular/core';
import { ATTOME_CONFIG, LangService, TranslatePipe, UnsavedWork } from '@attome/base';
import { CopyComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';

import { type CreateOidcProviderBody, type OidcProviderItem, SecurityAdminService, type UpdateOidcProviderBody } from '../security-admin.service';
import { type OidcDraft, applyPreset, bodyOf, draftOf, emptyDraft } from './provider-draft';

const LINK_MODES = ['link_only', 'create'] as const;

/** How Attome talks to one sign-in provider, and what happens to people it does not know yet. */
@Component({
  selector: 'xrm-provider-settings',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CopyComponent, OutcomeComponent, RecordPickerComponent, TranslatePipe],
  template: `
    <base-outcome [work]="work" />
    @let now = draft();
    <form class="field-stack" (submit)="$event.preventDefault(); save()">
      <fieldset class="bare field-stack" [disabled]="readonly()">
        <section class="card field-stack"><h2>{{ 'oidcAdmin.connection' | translate }}</h2>
          @if (!provider()) {
            <label class="field"><span>{{ 'oidcAdmin.preset' | translate }}</span>
              <select data-preset (change)="usePreset($any($event.target).value)"><option value="">{{ 'oidcAdmin.noPreset' | translate }}</option>
                @for (one of presets.value() ?? []; track one.key) { <option [value]="one.key" [selected]="now.preset === one.key">{{ one.display_name }}</option> }
              </select></label>
          }
          <div class="form-row-2">
            <label class="field"><span>{{ 'oidcAdmin.displayName' | translate }}</span><input required maxlength="200" dir="auto" autocomplete="off" data-name [value]="now.display_name" (input)="patch({ display_name: $any($event.target).value })" /><span class="hint">{{ 'oidcAdmin.displayNameHint' | translate }}</span></label>
            <label class="field"><span>{{ 'oidcAdmin.displayNameAr' | translate }}</span><input maxlength="200" dir="rtl" autocomplete="off" data-name-ar [value]="now.display_name_ar" (input)="patch({ display_name_ar: $any($event.target).value })" /></label>
          </div>
          @if (!provider()) {
            <label class="field"><span>{{ 'oidcAdmin.key' | translate }}</span><input required maxlength="64" pattern="[a-z0-9][a-z0-9\\-]*" dir="ltr" autocomplete="off" data-key [value]="now.key" (input)="patch({ key: $any($event.target).value })" /><span class="hint">{{ 'oidcAdmin.keyHint' | translate }}</span></label>
          }
          @if (back(); as address) {
            <div class="field"><span class="label">{{ 'oidcAdmin.back' | translate }}</span><p class="back" dir="ltr"><code data-back>{{ address }}</code><base-copy [text]="address" /></p><span class="hint">{{ 'oidcAdmin.backHint' | translate }}</span></div>
          }
          <label class="field"><span>{{ 'oidcAdmin.issuer' | translate }}</span><input required type="text" inputmode="url" dir="ltr" autocomplete="off" data-issuer [value]="now.issuer" (input)="patch({ issuer: $any($event.target).value })" /><span class="hint">{{ 'oidcAdmin.issuerHint' | translate }}</span></label>
          <div class="form-row-2">
            <label class="field"><span>{{ 'oidcAdmin.clientId' | translate }}</span><input required dir="ltr" autocomplete="off" data-client-id [value]="now.client_id" (input)="patch({ client_id: $any($event.target).value })" /></label>
            <label class="field"><span>{{ 'oidcAdmin.clientSecret' | translate }}</span><input type="password" dir="ltr" autocomplete="new-password" data-secret [required]="!provider()" [value]="now.client_secret" (input)="patch({ client_secret: $any($event.target).value })" />
              @if (provider()?.secret_set) { <span class="hint">{{ 'oidcAdmin.secretKept' | translate }}</span> }</label>
          </div>
        </section>
        <section class="card field-stack"><h2>{{ 'oidcAdmin.people' | translate }}</h2>
          <fieldset class="choice-cards"><legend>{{ 'oidcAdmin.linkMode' | translate }}</legend>
            @for (one of modes; track one) {
              <label><input type="radio" name="link-mode" [value]="one" [checked]="now.link_mode === one" (change)="patch({ link_mode: one })" /><strong>{{ 'oidcAdmin.linkModes.' + one | translate }}</strong><span class="hint">{{ 'oidcAdmin.linkModeText.' + one | translate }}</span></label>
            }
          </fieldset>
          @if (now.link_mode === 'create') {
            <div class="field"><label for="provider-role">{{ 'oidcAdmin.defaultRole' | translate }}</label><xrm-record-picker entity="role" inputId="provider-role" testId="provider-role" [disabled]="readonly()" [value]="now.default_role_ref" (valueChange)="patch({ default_role_ref: $event })" /><span class="hint">{{ 'oidcAdmin.defaultRoleHint' | translate }}</span></div>
          }
          <label class="checkbox-row"><input type="checkbox" data-trusted [checked]="now.trusted_for_mfa" (change)="patch({ trusted_for_mfa: $any($event.target).checked })" />{{ 'oidcAdmin.trustedForMfa' | translate }}</label>
          <label class="checkbox-row"><input type="checkbox" data-enabled [checked]="now.enabled" (change)="patch({ enabled: $any($event.target).checked })" />{{ 'oidcAdmin.enabledLabel' | translate }}</label>
        </section>
        <details class="card"><summary>{{ 'oidcAdmin.more' | translate }}</summary>
          <div class="field-stack">
            <label class="field"><span>{{ 'oidcAdmin.scopes' | translate }}</span><input dir="ltr" autocomplete="off" data-scopes [value]="now.scopes" (input)="patch({ scopes: $any($event.target).value })" /><span class="hint">{{ 'oidcAdmin.scopesHint' | translate }}</span></label>
            <label class="field"><span>{{ 'oidcAdmin.tenants' | translate }}</span><input dir="ltr" autocomplete="off" data-tenants [value]="now.tenant_allowlist" (input)="patch({ tenant_allowlist: $any($event.target).value })" /><span class="hint">{{ 'oidcAdmin.tenantsHint' | translate }}</span></label>
            <label class="field"><span>{{ 'oidcAdmin.claimMap' | translate }}</span><textarea rows="6" dir="ltr" spellcheck="false" class="code" data-claims [value]="now.claim_map" (input)="patch({ claim_map: $any($event.target).value })"></textarea><span class="hint">{{ 'oidcAdmin.claimMapHint' | translate }}</span></label>
          </div>
        </details>
      </fieldset>
      @if (!readonly()) { <div class="btn-row"><button type="submit" class="btn btn-primary" data-testid="oidc-save" [disabled]="work.busy() || !dirty()">{{ (provider() ? 'oidcAdmin.save' : 'oidcAdmin.create') | translate }}</button></div> }
    </form>
  `,
  styles: `
    :host { display: grid; gap: .75rem; }
    .back { align-items: center; display: flex; gap: .5rem; margin: 0; min-inline-size: 0; }
    .back code { overflow-wrap: anywhere; }
    .code { font-family: var(--font-mono, monospace); }
  `,
})
export class ProviderSettingsComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly lang = inject(LangService);
  private readonly config = inject(ATTOME_CONFIG);

  /** The provider as it is stored; without one a new one is made. */
  readonly provider = input<OidcProviderItem | null>(null);
  readonly readonly = input(false);
  readonly saved = output<OidcProviderItem>();

  protected readonly modes = LINK_MODES;
  protected readonly presets = answerTo(() => (this.provider() ? null : 1), () => this.service.listOidcPresets());
  /** What is stored; what was just saved until the provider is read again. */
  private readonly kept = linkedSignal<OidcDraft>(() => { const provider = this.provider(); return provider ? draftOf(provider) : emptyDraft(); });
  protected readonly draft = linkedSignal<OidcDraft>(() => this.kept());
  protected readonly dirty = computed(() => JSON.stringify(this.draft()) !== JSON.stringify(this.kept()));
  protected readonly work = pageWork();
  /** Where the provider sends people back to; it has to know this address. */
  protected readonly back = computed(() => {
    const key = this.provider()?.key ?? this.draft().key.trim();
    return key ? new URL(`/api/v1/auth/oidc/${encodeURIComponent(key)}/callback`, this.config.apiUrl || location.origin).href : null;
  });

  constructor() { inject(UnsavedWork).watch(() => this.dirty()); }

  protected patch(change: Partial<OidcDraft>): void { this.draft.update(draft => ({ ...draft, ...change })); }
  protected usePreset(key: string): void {
    const preset = this.presets.value()?.find(one => one.key === key);
    this.draft.update(draft => (preset ? applyPreset(draft, preset) : { ...draft, preset: '' }));
  }

  protected async save(): Promise<void> {
    const [provider, draft] = [this.provider(), this.draft()];
    const result = bodyOf(draft, !provider);
    this.work.clear();
    if ('invalid' in result) { this.work.failed.set(this.lang.translate(result.invalid)); return; }
    const done = await this.work.run(provider?.id
      ? this.service.updateOidcProvider(provider.id, result.body as UpdateOidcProviderBody, provider.row_version ?? 0)
      : this.service.createOidcProvider(result.body as unknown as CreateOidcProviderBody), this.lang.translate('oidcAdmin.saved'));
    if (!done) return;
    this.kept.set({ ...draft, client_secret: '' });
    this.saved.emit(done.answer);
  }
}
