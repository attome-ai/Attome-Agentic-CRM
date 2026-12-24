import { EntityRouteRegistry } from '@attome/xrm/core/entity';
import { WebportalFormComponent } from './forms/webportal-form/webportal-form.component';
import { WebportalUserFormComponent } from './forms/webportal-user-form/webportal-user-form.component';

// The record forms of a portal and of a portal's person: name, description and
// the fields a deployment added. Everything else about a portal is changed on
// its page (portal-admin/).
//
// Called from `EntityRouteRegistry.ensureLoaded`'s lazy `import()`, not
// eagerly — see that class's doc comment for why (260KB lazy-chunk cap).
export function registerPortalEntityForms(registry: EntityRouteRegistry): void {
  registry.register('webportal', { formComponent: WebportalFormComponent });
  registry.register('webportal_user', { formComponent: WebportalUserFormComponent });
}
