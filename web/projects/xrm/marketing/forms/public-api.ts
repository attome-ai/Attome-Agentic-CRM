/*
 * @attome/xrm/marketing/forms — the forms that marketers put on a website:
 * the record form of `marketing_form`, with the code to paste (E10-T2).
 */
import type { EntityRouteRegistry } from '@attome/xrm/core/entity/data';
import { MarketingFormComponent } from './marketing-form.component';

export { MarketingFormComponent } from './marketing-form.component';

export function registerMarketingEntityForms(registry: EntityRouteRegistry): void {
  registry.register('marketing_form', { formComponent: MarketingFormComponent });
}
