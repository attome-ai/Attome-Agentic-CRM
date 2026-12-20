import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ApiError, LangService, SdkService, TranslatePipe, type ApiComponents, type Page } from '@attome/base';
import { AdminService, type EntityMeta } from '@attome/xrm/core/admin/data';

type Schemas = ApiComponents['schemas'];
export type CustomerAccess = Schemas['CustomerAccess'];
export type CustomerAccessLevel = Schemas['AccessLevel'];

/** `customer_access::IDLE_MINUTES`: how long a signed-in chat may be quiet. */
export const IDLE_MINUTES = { min: 5, max: 1440 } as const;

/** `customer_access::AccessLevel`, narrowest first. */
export const CUSTOMER_ACCESS_LEVELS: readonly CustomerAccessLevel[] = ['knowledge', 'read', 'full'];

/** `actions::customer_records::CUSTOMER_ACTIONS`, each with its text's key. */
export const CUSTOMER_ACTIONS = [
  { id: 'customer.record.types', text: 'types' },
  { id: 'customer.record.list', text: 'list' },
  { id: 'customer.record.get', text: 'get' },
  { id: 'customer.record.lookup', text: 'lookup' },
  { id: 'customer.record.create', text: 'create' },
  { id: 'customer.record.update', text: 'update' },
  { id: 'customer.record.delete', text: 'delete' },
  // N18-T4: the portal operations.
  { id: 'customer.invoice.open', text: 'invoiceOpen' },
  { id: 'customer.invoice.pay', text: 'invoicePay' },
  { id: 'customer.subscription.list', text: 'subscriptionList' },
  { id: 'customer.subscription.change_quantity', text: 'subscriptionQuantity' },
  { id: 'customer.subscription.cancel', text: 'subscriptionCancel' },
  { id: 'customer.payment_method.list', text: 'paymentMethodList' },
  { id: 'customer.payment_method.remove', text: 'paymentMethodRemove' },
  { id: 'customer.order.list', text: 'orderList' },
  { id: 'customer.order.track', text: 'orderTrack' },
  { id: 'customer.shop.catalogue', text: 'shopCatalogue' },
  { id: 'customer.shop.cart', text: 'shopCart' },
  { id: 'customer.shop.set_cart_line', text: 'shopSetLine' },
  { id: 'customer.shop.checkout', text: 'shopCheckout' },
  { id: 'customer.shop.review', text: 'shopReview' },
  { id: 'customer.flow.list', text: 'flowList' },
  { id: 'customer.flow.run', text: 'flowRun' },
] as const;

/** The part of a web portal this screen shows (`provision::PortalDetail`). */
export interface AccessPortal {
  id:          string;
  name:        string;
  keyword:     string;
  portal_type: 'anonymous' | 'authenticated' | 'mixed';
  is_enabled:  boolean;
}

/** Whether a bot can serve `portal`: the server refuses any other. */
export function servesCustomers(portal: AccessPortal): boolean {
  return portal.is_enabled && portal.portal_type !== 'anonymous';
}

/**
 * What a customer-facing agent may do for the person it talks to (N18): the
 * web portal it serves, one level for visitors and one for signed-in
 * customers, and what it never touches. Saving applies to the next message,
 * in open chats too. The portal's roles say what there is to allow; this
 * only narrows it. Administrators only (the API refuses others). Logical CSS
 * only.
 */
@Component({
  selector:        'xrm-ai-agent-customer-access',
  standalone:      true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports:         [TranslatePipe],
  templateUrl:     './agent-customer-access.component.html',
  styleUrls:       ['./autonomy.component.css'],
})
export class AiAgentCustomerAccessComponent {
  private readonly sdk   = inject(SdkService);
  private readonly lang  = inject(LangService);
  private readonly admin = inject(AdminService);

  readonly agentId = input.required<string>();
  readonly levels  = CUSTOMER_ACCESS_LEVELS;
  readonly idle    = IDLE_MINUTES;
  readonly actions = CUSTOMER_ACTIONS;

  /** The setting being edited; `null` until it is read, so nothing is saved over an unread one. */
  readonly draft    = signal<CustomerAccess | null>(null);
  readonly portals  = signal<AccessPortal[]>([]);
  readonly entities = signal<EntityMeta[]>([]);
  readonly error    = signal<string | null>(null);
  readonly conflict = signal(false);
  readonly saved    = signal(false);
  readonly busy     = signal(false);
  /** Whether the chosen portal has a visitor role; `null` while not known. */
  readonly hasVisitorRole = signal<boolean | null>(null);
  /** The text in the "records to block" box that names no entity. */
  readonly unknownEntity = signal<string | null>(null);
  private readonly portalsLoaded = signal(false);

  /** Portals to choose from: the usable ones, and the stored one whatever its state. */
  readonly choices = computed(() => {
    const stored = this.draft()?.webportal_id;
    return this.portals().filter(p => servesCustomers(p) || p.id === stored);
  });
  /** The chosen portal was turned off, removed or no longer has accounts. */
  readonly portalUnusable = computed(() => {
    const stored = this.draft()?.webportal_id;
    if (!stored || !this.portalsLoaded()) return false;
    const portal = this.portals().find(p => p.id === stored);
    return !portal || !servesCustomers(portal);
  });
  /** Visitors are given something, but no role says what. */
  readonly needsVisitorRole = computed(() =>
    this.hasVisitorRole() === false && this.draft()?.visitor_level !== 'knowledge');

  constructor() {
    // Only another agent reloads: an edit to the draft must never read the stored setting over itself.
    effect(() => {
      const agentId = this.agentId();
      untracked(() => this.load(agentId));
    });
    this.sdk.get<Page<AccessPortal>>('/api/v1/admin/webportals', { query: { page: '1', page_size: '200' } }).subscribe({
      next: page => { this.portals.set(page.items ?? []); this.portalsLoaded.set(true); },
      error: (e: ApiError) => this.fail(e),
    });
    // Only suggestions: without them an entity's logical name can still be typed.
    this.admin.listEntities().subscribe({
      next: all => this.entities.set(all.filter(e => e.is_active).sort((a, b) => a.name.localeCompare(b.name))),
      error: () => this.entities.set([]),
    });
  }

  /** Reads the stored setting, dropping unsaved changes. */
  load(agentId: string): void {
    this.draft.set(null);
    this.error.set(null);
    this.conflict.set(false);
    this.saved.set(false);
    this.unknownEntity.set(null);
    this.sdk.get<CustomerAccess>(this.url(agentId)).subscribe({
      next: access => {
        if (this.agentId() !== agentId) return;
        this.draft.set(access);
        this.loadRoles(access.webportal_id ?? null);
      },
      error: (e: ApiError) => this.fail(e),
    });
  }

  choosePortal(id: string): void {
    this.edit({ webportal_id: id || null });
    this.loadRoles(id || null);
  }

  setLevel(who: 'visitor_level' | 'signed_in_level', level: string): void {
    const known = this.levels.find(l => l === level);
    if (known) this.edit({ [who]: known });
  }

  /** The text of a level: a visitor's `full` creates but never changes or removes. */
  levelText(who: 'visitor_level' | 'signed_in_level', level: CustomerAccessLevel): string {
    return 'aiCustomerAccess.levels.' + (level === 'full' && who === 'visitor_level' ? 'fullVisitor' : level);
  }

  blockAction(id: string, blocked: boolean): void {
    const rest = (this.draft()?.blocked_actions ?? []).filter(a => a !== id);
    this.edit({ blocked_actions: blocked ? [...rest, id] : rest });
  }

  /** Blocks the entity the box names, by logical or display name, and clears the box. */
  blockEntity(box: HTMLInputElement): void {
    const typed = box.value.trim();
    if (!typed) return;
    const all = this.entities();
    const match = all.find(e => e.logicalname === typed)
      ?? all.find(e => e.name.toLowerCase() === typed.toLowerCase());
    if (!match && all.length) {
      this.unknownEntity.set(typed);
      return;
    }
    this.unknownEntity.set(null);
    box.value = '';
    const name = match?.logicalname ?? typed;
    const blocked = this.draft()?.blocked_entities ?? [];
    if (!blocked.includes(name)) this.edit({ blocked_entities: [...blocked, name] });
  }

  /** Whether customers may sign in on WhatsApp and SMS with a one-time code. */
  setChannelSignIn(on: boolean): void {
    this.edit({ channel_sign_in: on });
  }

  /** Whether the agent answers customers in trial mode while it is in testing. */
  setTrialWithCustomers(on: boolean): void {
    this.edit({ trial_with_customers: on });
  }

  /** Minutes without a message before a chat's sign-in ends; a value out of range is kept out. */
  setIdleMinutes(value: string): void {
    const minutes = Number(value);
    if (Number.isInteger(minutes) && minutes >= IDLE_MINUTES.min && minutes <= IDLE_MINUTES.max) {
      this.edit({ signed_in_idle_minutes: minutes });
    }
  }

  unblockEntity(name: string): void {
    this.edit({ blocked_entities: (this.draft()?.blocked_entities ?? []).filter(e => e !== name) });
  }

  /** The display name of a logical name. */
  entityName(logicalname: string): string {
    return this.entities().find(e => e.logicalname === logicalname)?.name ?? logicalname;
  }

  save(): void {
    const draft = this.draft();
    if (!draft?.webportal_id || this.busy()) return;
    const agentId = this.agentId();
    const body: Schemas['SetCustomerAccess'] = {
      webportal_id:     draft.webportal_id,
      visitor_level:    draft.visitor_level,
      signed_in_level:  draft.signed_in_level,
      blocked_entities: draft.blocked_entities,
      blocked_actions:  draft.blocked_actions,
      channel_sign_in:  draft.channel_sign_in,
      trial_with_customers: draft.trial_with_customers,
      signed_in_idle_minutes: draft.signed_in_idle_minutes,
      row_version:      draft.row_version,
    };
    this.busy.set(true);
    this.error.set(null);
    this.conflict.set(false);
    this.sdk.put<CustomerAccess>(this.url(agentId), { body }).subscribe({
      next: stored => {
        this.busy.set(false);
        if (this.agentId() !== agentId) return;
        // An edit made while the save was on its way is kept, under the new version.
        if (this.draft() === draft) {
          this.draft.set(stored);
          this.saved.set(true);
        } else {
          this.draft.update(d => (d ? { ...d, row_version: stored.row_version } : d));
        }
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        if (e.kind === 'conflict') this.conflict.set(true);
        else this.fail(e);
      },
    });
  }

  private url(agentId: string): string {
    return `/api/v1/admin/ai/agents/${encodeURIComponent(agentId)}/customer-access`;
  }

  private edit(change: Partial<CustomerAccess>): void {
    this.saved.set(false);
    this.draft.update(d => (d ? { ...d, ...change } : d));
  }

  /** Reads whether the portal has a visitor role, to warn when a level needs one. */
  private loadRoles(portalId: string | null): void {
    this.hasVisitorRole.set(null);
    if (!portalId) return;
    this.sdk.get<Page<{ is_visitor: boolean }>>(`/api/v1/admin/webportals/${encodeURIComponent(portalId)}/roles`).subscribe({
      next: page => {
        if (this.draft()?.webportal_id === portalId) this.hasVisitorRole.set((page.items ?? []).some(r => r.is_visitor));
      },
      // The warning is a help only: a portal whose roles cannot be read gives none.
      error: () => this.hasVisitorRole.set(null),
    });
  }

  private fail(e: ApiError): void {
    this.error.set(this.lang.errorText(e));
  }
}
