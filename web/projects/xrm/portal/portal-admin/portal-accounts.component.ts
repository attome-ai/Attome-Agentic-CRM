import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { LangService, TranslatePipe, UnsavedWork } from '@attome/base';
import { MessageComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { FieldsPickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';

import { type AccountPolicy, PORTAL_PERSON, PortalsService, SIGNUP_MODES } from './portals.service';

/** What holds several values, written one below the other. */
const LISTS = ['signup_domains', 'oidc_providers', 'allowed_cidrs', 'username_blocked_words', 'username_reserved'] as const;
type List = typeof LISTS[number];
type Count = 'username_min_len' | 'username_max_len' | 'page_size_cap' | 'records_rpm';
/** The least and the most the server takes. */
const COUNTS: Record<Count, readonly [number, number]> = { username_min_len: [1, 64], username_max_len: [1, 64], page_size_cap: [1, 100], records_rpm: [60, 100_000] };

/** Fields somebody can fill in by hand. */
const EDITABLE = ['text', 'number', 'currency', 'date', 'date_time', 'time', 'bool', 'choice', 'color', 'icon', 'rich_text'];
/** What people can never change of themself, whatever is chosen here; the server says the same. */
const NEVER_THEIRS = [
  'id', 'name', 'email', 'username', 'status', 'webportal_ref', 'name_hash', 'created_by', 'modified_by', 'created_at', 'modified_at', 'owner_ref', 'owner_type', 'org_ref', 'is_active', 'row_version',
];

type Draft = Omit<AccountPolicy, List> & Record<List, string>;

const lines = (text: string) => text.split(/[\n,]+/).map(line => line.trim()).filter(Boolean);
function draftOf(policy: AccountPolicy): Draft {
  return { ...policy, ...Object.fromEntries(LISTS.map(list => [list, policy[list].join('\n')])) as Record<List, string> };
}
function policyOf(draft: Draft): AccountPolicy {
  return {
    ...draft, ...Object.fromEntries(LISTS.map(list => [list, lines(draft[list])])) as Record<List, string[]>,
    signup_domains: lines(draft.signup_domains.toLowerCase()), terms_version: draft.terms_version?.trim() || null, privacy_version: draft.privacy_version?.trim() || null,
  };
}

/** Who may make an account in a portal, and what holds for everybody who has one. */
@Component({
  selector: 'xrm-portal-accounts',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FieldsPickerComponent, MessageComponent, OutcomeComponent, TranslatePipe],
  template: `
    <base-outcome [work]="work" />
    @if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
    @else if (draft(); as now) {
      <form class="field-stack" (submit)="$event.preventDefault(); save()">
        <section class="card field-stack">
          <fieldset class="choice-cards"><legend>{{ 'portalAdmin.accounts.who' | translate }}</legend>
            @for (mode of modes; track mode) {
              <label><input type="radio" name="portal-signup" [value]="mode" [checked]="now.signup_mode === mode" (change)="patch({ signup_mode: mode })" /><strong>{{ 'portalAdmin.accounts.mode.' + mode | translate }}</strong><span class="hint">{{ 'portalAdmin.accounts.modeHint.' + mode | translate }}</span></label>
            }
          </fieldset>
          @if (now.signup_mode === 'domain_allowlist') {
            <label class="field"><span>{{ 'portalAdmin.accounts.domains' | translate }}</span>
              <textarea required rows="3" dir="ltr" spellcheck="false" placeholder="example.com" data-list="signup_domains" [value]="now.signup_domains" (input)="patch({ signup_domains: $any($event.target).value })"></textarea><span class="hint">{{ 'portalAdmin.accounts.perLine' | translate }}</span></label>
          }
          @if (now.signup_mode !== 'invite_only') {
            <label class="field"><span>{{ 'portalAdmin.accounts.role' | translate }}</span>
              <select data-signup-role (change)="patch({ signup_role_ref: $any($event.target).value || null })">
                <option value="" [selected]="!now.signup_role_ref">{{ 'portalAdmin.people.noRole' | translate }}</option>
                @for (role of roles.value(); track role.id) { @if (!role.is_visitor) { <option [value]="role.id" [selected]="now.signup_role_ref === role.id">{{ role.name }}</option> } }
              </select><span class="hint">{{ 'portalAdmin.accounts.roleHint' | translate }}</span></label>
          }
          <label class="field"><span>{{ 'portalAdmin.accounts.providers' | translate }}</span>
            <textarea rows="2" dir="ltr" spellcheck="false" data-list="oidc_providers" [value]="now.oidc_providers" (input)="patch({ oidc_providers: $any($event.target).value })"></textarea><span class="hint">{{ 'portalAdmin.accounts.providersHint' | translate }}</span></label>
        </section>
        <section class="card field-stack"><h2>{{ 'portalAdmin.accounts.profile' | translate }}</h2>
          <div class="field"><label for="portal-profile">{{ 'portalAdmin.accounts.fields' | translate }}</label>
            <xrm-fields-picker [entity]="person" [types]="editable" [except]="fixed()" inputId="portal-profile" testId="portal-profile" [names]="now.editable_profile_fields" (namesChange)="patch({ editable_profile_fields: [...$event] })" /></div>
          <div class="form-row-2">
            <label class="field"><span>{{ 'portalAdmin.accounts.terms' | translate }}</span>
              <input maxlength="100" dir="auto" autocomplete="off" data-terms [value]="now.terms_version ?? ''" (input)="patch({ terms_version: $any($event.target).value })" /></label>
            <label class="field"><span>{{ 'portalAdmin.accounts.privacy' | translate }}</span>
              <input maxlength="100" dir="auto" autocomplete="off" data-privacy [value]="now.privacy_version ?? ''" (input)="patch({ privacy_version: $any($event.target).value })" /></label>
          </div>
          <p class="hint">{{ 'portalAdmin.accounts.termsHint' | translate }}</p>
        </section>
        <details class="card"><summary>{{ 'portalAdmin.accounts.names' | translate }}</summary>
          <div class="field-stack">
            <div class="form-row-2">
              @for (count of ['username_min_len', 'username_max_len']; track count) {
                <label class="field"><span>{{ 'portalAdmin.accounts.count.' + count | translate }}</span><input type="number" required step="1" [min]="least(count)" [max]="most(count)" [attr.data-count]="count" [value]="number(now, count)" (input)="patchCount(count, $any($event.target).valueAsNumber)" /></label>
              }
            </div>
            <div class="form-row-2">
              <label class="field"><span>{{ 'portalAdmin.accounts.blocked' | translate }}</span>
                <textarea rows="3" spellcheck="false" data-list="username_blocked_words" [value]="now.username_blocked_words" (input)="patch({ username_blocked_words: $any($event.target).value })"></textarea><span class="hint">{{ 'portalAdmin.accounts.blockedHint' | translate }}</span></label>
              <label class="field"><span>{{ 'portalAdmin.accounts.reserved' | translate }}</span>
                <textarea rows="3" spellcheck="false" data-list="username_reserved" [value]="now.username_reserved" (input)="patch({ username_reserved: $any($event.target).value })"></textarea><span class="hint">{{ 'portalAdmin.accounts.reservedHint' | translate }}</span></label>
            </div>
          </div>
        </details>
        <details class="card"><summary>{{ 'portalAdmin.accounts.limits' | translate }}</summary>
          <div class="field-stack">
            <div class="form-row-2">
              @for (count of ['page_size_cap', 'records_rpm']; track count) {
                <label class="field"><span>{{ 'portalAdmin.accounts.count.' + count | translate }}</span><input type="number" required step="1" [min]="least(count)" [max]="most(count)" [attr.data-count]="count" [value]="number(now, count)" (input)="patchCount(count, $any($event.target).valueAsNumber)" /></label>
              }
            </div>
            <label class="field"><span>{{ 'portalAdmin.accounts.networks' | translate }}</span>
              <textarea rows="3" dir="ltr" spellcheck="false" placeholder="203.0.113.0/24" data-list="allowed_cidrs" [value]="now.allowed_cidrs" (input)="patch({ allowed_cidrs: $any($event.target).value })"></textarea><span class="hint">{{ 'portalAdmin.accounts.networksHint' | translate }}</span></label>
            <label class="checkbox-row"><input type="checkbox" data-trusted [checked]="now.trusted_server_login" (change)="patch({ trusted_server_login: $any($event.target).checked })" />{{ 'portalAdmin.accounts.trusted' | translate }}</label>
            <p class="hint">{{ 'portalAdmin.accounts.trustedHint' | translate }}</p>
          </div>
        </details>
        <div class="btn-row"><button type="submit" class="btn btn-primary" data-save [disabled]="work.busy() || !dirty() || !ready()">{{ 'portalAdmin.save' | translate }}</button></div>
      </form>
    } @else { <base-message kind="loading" /> }
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class PortalAccountsComponent {
  private readonly service = inject(PortalsService);
  private readonly lang = inject(LangService);

  readonly portal = input.required<string>();

  protected readonly person = PORTAL_PERSON;
  protected readonly modes = SIGNUP_MODES;
  protected readonly editable = EDITABLE;
  protected readonly fixed = computed(() => [...NEVER_THEIRS, ...(this.draft()?.editable_profile_fields ?? [])]);

  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ portal: this.portal(), turn: this.turn() }), ({ portal }) => this.service.policy(portal));
  protected readonly roles = answerTo(() => this.portal(), portal => this.service.roles(portal));
  /** What is stored, also right after it was saved. */
  private readonly kept = linkedSignal<Draft | null>(() => { const policy = this.found.value(); return policy ? draftOf(policy) : null; });
  protected readonly draft = linkedSignal<Draft | null>(() => this.kept());
  protected readonly dirty = computed(() => { const [now, kept] = [this.draft(), this.kept()]; return !!now && !!kept && JSON.stringify(policyOf(now)) !== JSON.stringify(policyOf(kept)); });
  protected readonly ready = computed(() => {
    const now = this.draft();
    if (!now) return false;
    const inRange = (Object.keys(COUNTS) as Count[]).every(count => Number.isInteger(now[count]) && now[count] >= COUNTS[count][0] && now[count] <= COUNTS[count][1]);
    return inRange && now.username_min_len <= now.username_max_len && (now.signup_mode !== 'domain_allowlist' || lines(now.signup_domains).length > 0);
  });
  protected readonly work = pageWork();

  constructor() { inject(UnsavedWork).watch(() => this.dirty()); }

  protected least(count: string): number { return COUNTS[count as Count][0]; }
  protected most(count: string): number { return COUNTS[count as Count][1]; }
  protected number(now: Draft, count: string): number { return now[count as Count]; }
  protected patch(change: Partial<Draft>): void { this.draft.update(draft => draft && { ...draft, ...change }); }
  protected patchCount(count: string, value: number): void { this.patch({ [count]: value }); }

  protected async save(): Promise<void> {
    const now = this.draft();
    if (!now || !this.ready() || !this.dirty()) return;
    const done = await this.work.run(this.service.setPolicy(this.portal(), policyOf(now)), this.lang.translate('portalAdmin.saved'));
    if (done) this.kept.set(draftOf(done.answer));
  }
}
