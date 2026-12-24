import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { type ApiComponents, LangService, SdkService, TranslatePipe, UnsavedWork } from '@attome/base';
import { MessageComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { TypesPickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';

type Schemas = ApiComponents['schemas'];
export type CustomerAccess = Schemas['CustomerAccess'];
export type CustomerAccessLevel = Schemas['AccessLevel'];

/** `customer_access::IDLE_MINUTES`: how long a signed-in chat may be quiet. */
export const IDLE_MINUTES = { min: 5, max: 1440 } as const;

/** `customer_access::AccessLevel`, the least first. */
export const CUSTOMER_ACCESS_LEVELS: readonly CustomerAccessLevel[] = ['knowledge', 'read', 'full'];

/** `actions::customer_records::CUSTOMER_ACTIONS`, each with its text's key, by what they are about. */
export const CUSTOMER_ACTIONS = [
  { about: 'records', actions: [
    { id: 'customer.record.types', text: 'types' }, { id: 'customer.record.list', text: 'list' }, { id: 'customer.record.get', text: 'get' }, { id: 'customer.record.lookup', text: 'lookup' },
    { id: 'customer.record.create', text: 'create' }, { id: 'customer.record.update', text: 'update' }, { id: 'customer.record.delete', text: 'delete' },
  ] },
  { about: 'billing', actions: [
    { id: 'customer.invoice.open', text: 'invoiceOpen' }, { id: 'customer.invoice.pay', text: 'invoicePay' }, { id: 'customer.subscription.list', text: 'subscriptionList' },
    { id: 'customer.subscription.change_quantity', text: 'subscriptionQuantity' }, { id: 'customer.subscription.cancel', text: 'subscriptionCancel' },
    { id: 'customer.payment_method.list', text: 'paymentMethodList' }, { id: 'customer.payment_method.remove', text: 'paymentMethodRemove' },
  ] },
  { about: 'shop', actions: [
    { id: 'customer.shop.catalogue', text: 'shopCatalogue' }, { id: 'customer.shop.cart', text: 'shopCart' }, { id: 'customer.shop.set_cart_line', text: 'shopSetLine' }, { id: 'customer.shop.checkout', text: 'shopCheckout' },
    { id: 'customer.order.list', text: 'orderList' }, { id: 'customer.order.track', text: 'orderTrack' }, { id: 'customer.shop.review', text: 'shopReview' },
  ] },
  { about: 'services', actions: [{ id: 'customer.flow.list', text: 'flowList' }, { id: 'customer.flow.run', text: 'flowRun' }] },
] as const;

/** The part of a web portal this page shows (`provision::PortalDetail`). */
export interface AccessPortal {
  id: string;
  name: string;
  keyword: string;
  portal_type: 'anonymous' | 'authenticated' | 'mixed';
  is_enabled: boolean;
}

/** Whether an agent can serve the customers of a portal: the server refuses any other. */
export function servesCustomers(portal: AccessPortal): boolean {
  return portal.is_enabled && portal.portal_type !== 'anonymous';
}

/**
 * What an agent may do for the customers it talks to: which portal they belong
 * to, one level for visitors and one for people who are signed in, and what it
 * never touches. The portal's roles say what there is to allow; this only
 * narrows it. A change counts from the next message on, in open chats too.
 */
@Component({
  selector: 'xrm-ai-agent-customer-access',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, OutcomeComponent, TranslatePipe, TypesPickerComponent],
  template: `
    <p class="muted">{{ 'aiCustomerAccess.lead' | translate }}</p>
    <base-outcome [work]="work" />
    @if (stored.error(); as text) { <base-message kind="error" [text]="text" (retry)="again()" /> }
    @else if (draft(); as now) {
      <form class="page-stack" (submit)="$event.preventDefault(); save()">
        <section class="xf-section">
          <div class="xf-section-header"><h2 class="xf-section-title">{{ 'aiCustomerAccess.may' | translate }}</h2></div>
          <div class="xf-section-body"><div class="field-stack">
            <label class="field"><span>{{ 'aiCustomerAccess.portal' | translate }}</span>
              <select required data-portal (change)="choosePortal($any($event.target).value)">
                <option value="" [selected]="!now.webportal_id">{{ 'aiCustomerAccess.choosePortal' | translate }}</option>
                @for (one of choices(); track one.id) { <option [value]="one.id" [selected]="one.id === now.webportal_id">{{ one.name }}</option> }
              </select>
              <span class="hint">{{ 'aiCustomerAccess.portalHint' | translate }}</span>
            </label>
            @if (unusable()) { <p class="notice" data-tone="warning" data-portal-unusable><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'aiCustomerAccess.portalUnusable' | translate }}</p> }
            <div class="form-row-2">
              @for (who of people; track who) {
                <label class="field"><span>{{ 'aiCustomerAccess.' + who | translate }}</span>
                  <select [attr.data-level]="who" (change)="setLevel(who, $any($event.target).value)">
                    @for (level of levels; track level) { <option [value]="level" [selected]="now[who] === level">{{ 'aiCustomerAccess.levels.' + (level === 'full' && who === 'visitor_level' ? 'fullVisitor' : level) | translate }}</option> }
                  </select>
                  <span class="hint">{{ 'aiCustomerAccess.' + who + 'Hint' | translate }}</span>
                </label>
              }
            </div>
            @if (needsVisitorRole()) { <p class="notice" data-tone="warning" data-no-visitor-role><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'aiCustomerAccess.noVisitorRole' | translate }}</p> }
          </div></div>
        </section>

        <section class="xf-section">
          <div class="xf-section-header"><h2 class="xf-section-title">{{ 'aiCustomerAccess.signingIn' | translate }}</h2></div>
          <div class="xf-section-body"><div class="field-stack">
            <label class="checkbox-row"><input type="checkbox" data-channel-sign-in [checked]="now.channel_sign_in" (change)="edit({ channel_sign_in: $any($event.target).checked })" /><span>{{ 'aiCustomerAccess.channelSignIn' | translate }}<br /><span class="hint">{{ 'aiCustomerAccess.channelSignInHint' | translate }}</span></span></label>
            <label class="field short"><span>{{ 'aiCustomerAccess.idle' | translate }}</span><input type="number" required step="1" inputmode="numeric" data-idle [min]="idle.min" [max]="idle.max" [value]="now.signed_in_idle_minutes" (change)="setIdle($any($event.target))" /><span class="hint">{{ 'aiCustomerAccess.idleHint' | translate }}</span></label>
          </div></div>
        </section>

        <section class="xf-section">
          <div class="xf-section-header"><h2 class="xf-section-title">{{ 'aiCustomerAccess.never' | translate }}</h2></div>
          <div class="xf-section-body"><div class="field-stack">
            <div class="form-row-2">
              @for (group of actions; track group.about) {
                <fieldset><legend>{{ 'aiCustomerAccess.about.' + group.about | translate }}</legend>
                  @for (one of group.actions; track one.id) { <label class="checkbox-row"><input type="checkbox" [attr.data-action]="one.id" [checked]="now.blocked_actions.includes(one.id)" (change)="block(one.id, $any($event.target).checked)" /><span>{{ 'aiCustomerAccess.actions.' + one.text | translate }}</span></label> }
                </fieldset>
              }
            </div>
            <div class="field"><label for="ca-types">{{ 'aiCustomerAccess.blockedTypes' | translate }}</label><xrm-types-picker inputId="ca-types" testId="blocked-types" [names]="now.blocked_entities" (namesChange)="edit({ blocked_entities: [...$event] })" /><span class="hint">{{ 'aiCustomerAccess.blockedTypesHint' | translate }}</span></div>
          </div></div>
        </section>

        <section class="xf-section">
          <div class="xf-section-header"><h2 class="xf-section-title">{{ 'aiCustomerAccess.testing' | translate }}</h2></div>
          <div class="xf-section-body"><label class="checkbox-row"><input type="checkbox" data-trial-with-customers [checked]="now.trial_with_customers" (change)="edit({ trial_with_customers: $any($event.target).checked })" /><span>{{ 'aiCustomerAccess.trialWithCustomers' | translate }}<br /><span class="hint">{{ 'aiCustomerAccess.trialWithCustomersHint' | translate }}</span></span></label></div>
        </section>

        <div class="btn-row">
          <button type="submit" class="btn btn-primary" data-save [disabled]="work.busy() || !now.webportal_id || !changed()">{{ 'aiCustomerAccess.save' | translate }}</button>
          @if (outdated()) { <button type="button" class="btn" data-reload (click)="again()">{{ 'aiCustomerAccess.reload' | translate }}</button> }
        </div>
      </form>
    } @else { <base-message kind="loading" [rows]="4" /> }
  `,
  styles: 'p { margin: 0; } .short input { max-inline-size: 8rem; }',
  host: { class: 'page-stack' },
})
export class AiAgentCustomerAccessComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  readonly agentId = input.required<string>();

  protected readonly levels = CUSTOMER_ACCESS_LEVELS;
  protected readonly people = ['signed_in_level', 'visitor_level'] as const;
  protected readonly idle = IDLE_MINUTES;
  protected readonly actions = CUSTOMER_ACTIONS;

  private readonly at = computed(() => `/api/v1/admin/ai/agents/${encodeURIComponent(this.agentId())}/customer-access`);
  private readonly turn = signal(0);
  protected readonly stored = answerTo(() => ({ at: this.at(), turn: this.turn() }), ({ at }) => this.sdk.get<CustomerAccess>(at));
  private readonly portals = answerTo(() => true, () => this.sdk.getAllPages<AccessPortal>('/api/v1/admin/webportals'));
  protected readonly work = pageWork();

  /** What the server holds, and what is being edited: `null` until it was read, so nothing is written over what nobody has seen. */
  private readonly known = signal<CustomerAccess | null>(null);
  protected readonly draft = signal<CustomerAccess | null>(null);
  protected readonly changed = computed(() => JSON.stringify(this.draft()) !== JSON.stringify(this.known()));
  /** Somebody else has saved this in the meantime. */
  protected readonly outdated = signal(false);

  private readonly portal = computed(() => this.draft()?.webportal_id ?? null);
  /** The portals that have customers to serve, and the one chosen, whatever became of it. */
  protected readonly choices = computed(() => (this.portals.value() ?? []).filter(one => servesCustomers(one) || one.id === this.portal()));
  protected readonly unusable = computed(() => {
    const chosen = this.portal();
    const all = this.portals.value();
    return !!chosen && !!all && !all.some(one => one.id === chosen && servesCustomers(one));
  });
  private readonly roles = answerTo(() => this.portal(), id => this.sdk.getAllPages<{ is_visitor: boolean }>(`/api/v1/admin/webportals/${encodeURIComponent(id)}/roles`));
  /** Visitors are given something, but no role of the portal says what. */
  protected readonly needsVisitorRole = computed(() => {
    const roles = this.roles.loading() ? null : this.roles.value();
    return !!roles && !roles.some(one => one.is_visitor) && this.draft()?.visitor_level !== 'knowledge';
  });

  constructor() {
    effect(() => {
      const stored = this.stored.value() ?? null;
      untracked(() => { this.known.set(stored); this.draft.set(stored); });
    });
    inject(UnsavedWork).watch(() => this.changed());
  }

  /** Reads it again; what was not saved is dropped. */
  protected again(): void {
    this.outdated.set(false);
    this.work.clear();
    this.draft.set(this.known());
    this.turn.update(turn => turn + 1);
  }

  protected edit(change: Partial<CustomerAccess>): void {
    this.work.clear();
    this.draft.update(now => (now ? { ...now, ...change } : now));
  }

  protected choosePortal(id: string): void { this.edit({ webportal_id: id || null }); }

  protected setLevel(who: 'signed_in_level' | 'visitor_level', chosen: string): void {
    const level = CUSTOMER_ACCESS_LEVELS.find(one => one === chosen);
    if (level) this.edit({ [who]: level });
  }

  protected block(id: string, blocked: boolean): void {
    const rest = (this.draft()?.blocked_actions ?? []).filter(one => one !== id);
    this.edit({ blocked_actions: blocked ? [...rest, id] : rest });
  }

  /** A number of minutes the server would refuse goes back to what it was. */
  protected setIdle(field: HTMLInputElement): void {
    const minutes = Number(field.value);
    if (Number.isInteger(minutes) && minutes >= IDLE_MINUTES.min && minutes <= IDLE_MINUTES.max) this.edit({ signed_in_idle_minutes: minutes });
    else field.value = String(this.draft()?.signed_in_idle_minutes ?? IDLE_MINUTES.min);
  }

  protected async save(): Promise<void> {
    const now = this.draft();
    if (!now?.webportal_id) return;
    const { webportal_id, visitor_level, signed_in_level, blocked_entities, blocked_actions, channel_sign_in, trial_with_customers, signed_in_idle_minutes, row_version } = now;
    const body: Schemas['SetCustomerAccess'] = { webportal_id, visitor_level, signed_in_level, blocked_entities, blocked_actions, channel_sign_in, trial_with_customers, signed_in_idle_minutes, row_version };
    const conflict = this.lang.translate('aiCustomerAccess.conflict');
    const done = await this.work.run(this.sdk.put<CustomerAccess>(this.at(), { body }), this.lang.translate('aiCustomerAccess.saved'), conflict);
    this.outdated.set(this.work.failed() === conflict);
    if (!done) return;
    this.known.set(done.answer);
    // What was changed while it was on its way stays, on top of the version the server holds now.
    this.draft.update(at => (at === now || !at ? done.answer : { ...at, row_version: done.answer.row_version }));
  }
}
