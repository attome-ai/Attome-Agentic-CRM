import type { EntityRouteRegistry } from '@attome/xrm/core/entity/data';

// The contract-management vertical's entity forms (verticals/contract-management/bundle.json).
// SYSTEM-CHANGES.md Topic 14: every entity has its own form in code; these are
// bundle scaffolds (scripts/bundle-to-form-component.mjs) on the shared base
// form, still to be designed by hand (D-773). The vertical's entities exist
// only where its bundle is installed, so an unused registration is inert.
//
// Called from `EntityRouteRegistry.ensureLoaded`'s lazy `import()`, not
// eagerly — see that class's doc comment for why (260KB lazy-chunk cap).
export function registerContractManagementEntityForms(registry: EntityRouteRegistry): void {
  registry.register('amendment', { loadFormComponent: () => import('./forms/amendment-form/amendment-form.component').then(m => m.AmendmentFormComponent) });
  registry.register('clause', { loadFormComponent: () => import('./forms/clause-form/clause-form.component').then(m => m.ClauseFormComponent) });
  registry.register('contract', { loadFormComponent: () => import('./forms/contract-form/contract-form.component').then(m => m.ContractFormComponent) });
  registry.register('obligation', { loadFormComponent: () => import('./forms/obligation-form/obligation-form.component').then(m => m.ObligationFormComponent) });
  registry.register('contract_playbook_rule', { loadFormComponent: () => import('./forms/contract-playbook-rule-form/contract-playbook-rule-form.component').then(m => m.ContractPlaybookRuleFormComponent) });
  registry.register('contract_version', { loadFormComponent: () => import('./forms/contract-version-form/contract-version-form.component').then(m => m.ContractVersionFormComponent) });
  registry.register('contract_comparison', { loadFormComponent: () => import('./forms/contract-comparison-form/contract-comparison-form.component').then(m => m.ContractComparisonFormComponent) });
  registry.register('contract_import', { loadFormComponent: () => import('./forms/contract-import-form/contract-import-form.component').then(m => m.ContractImportFormComponent) });
  registry.register('counterparty_match_proposal', { loadFormComponent: () => import('./forms/counterparty-match-proposal-form/counterparty-match-proposal-form.component').then(m => m.CounterpartyMatchProposalFormComponent) });
}
