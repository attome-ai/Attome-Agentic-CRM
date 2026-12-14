import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { EntityRouteRegistry, SelectionAction } from '@attome/xrm/core/entity';
import { defer } from 'rxjs';

// The sales vertical's entity forms (verticals/sales/bundle.json).
// SYSTEM-CHANGES.md Topic 14: every entity has its own form in code; these are
// bundle scaffolds (scripts/bundle-to-form-component.mjs) on the shared base
// form, still to be designed by hand (D-773). The vertical's entities exist
// only where its bundle is installed, so an unused registration is inert.
//
// Called from `EntityRouteRegistry.ensureLoaded`'s lazy `import()`, not
// eagerly — see that class's doc comment for why (260KB lazy-chunk cap).
/** D21-T11: "Start dialer" on one active call list opens the dialer for it. */
export function callListActions(): SelectionAction[] {
  const router = inject(Router);
  return [{
    key: 'sales-start-dialer',
    labelKey: 'salesDialer.start',
    style: 'primary',
    isVisible: rows => rows.length === 1 && rows[0]['status'] === 'active',
    run: id => defer(() => router.navigate(['/xrm/sales/dialer', id])),
  }];
}

export function registerSalesEntityForms(registry: EntityRouteRegistry): void {
  registry.register('call_list', { selectionActions: callListActions() });
  registry.register('order', { loadFormComponent: () => import('./forms/order-form/order-form.component').then(m => m.OrderFormComponent) });
  registry.register('price_list', { loadFormComponent: () => import('./forms/price-list-form/price-list-form.component').then(m => m.PriceListFormComponent) });
  registry.register('price_list_item', { loadFormComponent: () => import('./forms/price-list-item-form/price-list-item-form.component').then(m => m.PriceListItemFormComponent) });
  registry.register('product', { loadFormComponent: () => import('./forms/product-form/product-form.component').then(m => m.ProductFormComponent) });
  registry.register('quote', { loadFormComponent: () => import('./forms/quote-form/quote-form.component').then(m => m.QuoteFormComponent) });
  registry.register('quote_line', { loadFormComponent: () => import('./forms/quote-line-form/quote-line-form.component').then(m => m.QuoteLineFormComponent) });
  registry.register('territory', { loadFormComponent: () => import('./forms/territory-form/territory-form.component').then(m => m.TerritoryFormComponent) });
  registry.register('call_analysis', { loadFormComponent: () => import('./forms/call-analysis-form/call-analysis-form.component').then(m => m.CallAnalysisFormComponent) });
  registry.register('call_tracker', { loadFormComponent: () => import('./forms/call-tracker-form/call-tracker-form.component').then(m => m.CallTrackerFormComponent) });
  registry.register('points_model', { loadFormComponent: () => import('./forms/points-model-form/points-model-form.component').then(m => m.PointsModelFormComponent) });
  registry.register('points_rule', { loadFormComponent: () => import('./forms/points-rule-form/points-rule-form.component').then(m => m.PointsRuleFormComponent) });
  registry.register('points_score', { loadFormComponent: () => import('./forms/points-score-form/points-score-form.component').then(m => m.PointsScoreFormComponent) });
  registry.register('call_finding', { loadFormComponent: () => import('./forms/call-finding-form/call-finding-form.component').then(m => m.CallFindingFormComponent) });
  registry.register('call_scorecard', { loadFormComponent: () => import('./forms/call-scorecard-form/call-scorecard-form.component').then(m => m.CallScorecardFormComponent) });
  registry.register('call_scorecard_answer', { loadFormComponent: () => import('./forms/call-scorecard-answer-form/call-scorecard-answer-form.component').then(m => m.CallScorecardAnswerFormComponent) });
  registry.register('call_comment', { loadFormComponent: () => import('./forms/call-comment-form/call-comment-form.component').then(m => m.CallCommentFormComponent) });
  registry.register('call_library', { loadFormComponent: () => import('./forms/call-library-form/call-library-form.component').then(m => m.CallLibraryFormComponent) });
  registry.register('call_library_item', { loadFormComponent: () => import('./forms/call-library-item-form/call-library-item-form.component').then(m => m.CallLibraryItemFormComponent) });
  registry.register('call_daily_aggregate', { loadFormComponent: () => import('./forms/call-daily-aggregate-form/call-daily-aggregate-form.component').then(m => m.CallDailyAggregateFormComponent) });
}
