import type { EntityRouteRegistry } from '@attome/xrm/core/entity/data';

/**
 * The verticals' entity-form modules (verticals/<name>/bundle.json, one entry
 * point each), the registration function each exports, and the entities it
 * registers. An entity whose pack ships its form
 * (`packs/<pack>/model/form/<pack>/<entity>.json`) has no hand-written form and
 * is not listed: it opens in the plan form (A12-T5). `attome-metadata-form-loaders.ts` registers a loader per entity
 * from this table; `xrm-shell.load.ts` (main bundle) reads it too, so on a
 * vertical's form URL the module and the form itself start downloading with
 * the app's first lazy chunks instead of after the signed-in route tree has
 * evaluated (AA14-T6). Free of Angular imports, so the main bundle carries
 * only this table and its `import()` thunks.
 *
 * A vertical's registration only calls `registry.register` (no `inject()`),
 * which is what lets `prefetchVerticalForm` run it against a stand-in.
 */
export interface VerticalEntityModule {
  readonly load: () => Promise<object>;
  /** The module's export that registers its forms. */
  readonly register: string;
  readonly entities: readonly string[];
}

export type VerticalRegister = (registry: Pick<EntityRouteRegistry, 'register'>) => void;

export const VERTICAL_ENTITY_MODULES: readonly VerticalEntityModule[] = [
  {
    load: () => import('@attome/xrm/verticals/contract-management'), register: 'registerContractManagementEntityForms',
    entities: [
      'contract_playbook_rule', 'contract_version', 'contract_comparison', 'contract_import',
      'counterparty_match_proposal',
    ],
  },
  { load: () => import('@attome/xrm/verticals/crm'), register: 'registerCrmEntityForms', entities: ['account', 'contact', 'opportunity', 'lead'] },
  { load: () => import('@attome/xrm/verticals/finance'), register: 'registerFinanceEntityForms', entities: ['invoice'] },
  { load: () => import('@attome/xrm/verticals/billing'), register: 'registerBillingEntityForms', entities: ['region_tax_rate'] },
  // Prices, VAT and totals of document lines; their forms come from their packs.
  { load: () => import('@attome/xrm/verticals/lines'), register: 'registerDocumentLines', entities: ['quote_line', 'order_line', 'invoice_line'] },
  {
    load: () => import('@attome/xrm/verticals/human-resources'), register: 'registerHumanResourcesEntityForms',
    entities: ['performance_review'],
  },
  {
    load: () => import('@attome/xrm/verticals/sales'), register: 'registerSalesEntityForms',
    entities: [
      // What can be done with them; their forms come from the pack.
      'quote', 'order',
      'call_analysis', 'call_tracker', 'call_finding', 'call_scorecard', 'call_scorecard_answer',
      'call_comment', 'call_library', 'call_library_item', 'call_daily_aggregate',
      'points_model', 'points_rule', 'points_score',
      // D21-T11: "Start dialer" on the call list's list view.
      'call_list',
    ],
  },
  {
    load: () => import('@attome/xrm/verticals/vendor-supplier'), register: 'registerVendorSupplierEntityForms',
    entities: ['vendor', 'vendor_evaluation'],
  },
];

/**
 * AA14-T6: on a form URL whose entity a vertical registers, starts that
 * vertical's module and, once it is in, the entity's form module. The real
 * registration later runs from the same (by then cached) modules. Any
 * failure is left to that registration, which reports it.
 */
export function prefetchVerticalForm(candidates: readonly string[]): void {
  for (const name of candidates) {
    const owner = VERTICAL_ENTITY_MODULES.find(m => m.entities.includes(name));
    if (!owner) continue;
    owner.load().then(m => {
      const register = (m as Record<string, unknown>)[owner.register] as VerticalRegister | undefined;
      register?.({
        register: (entity, override) => {
          if (entity === name) override.loadFormComponent?.().catch(() => undefined);
        },
      });
    }).catch(() => undefined);
    return;
  }
}
