import { ChangeDetectionStrategy, Component, OnInit, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { entityListRoute } from '@attome/xrm/core/entity/data';
import { EntityNamePipe } from '@attome/xrm/core/shipped-names';

/**
 * What `EntityRouterComponent` shows when an entity's own form in code could
 * not be loaded (its import failed). An entity with no form of its own opens
 * in the default form instead. It says so plainly rather than showing another
 * layout, and logs a `console.error` so the gap is visible in the client error
 * trail.
 */
@Component({
  selector:   'xrm-missing-form-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports:    [EntityNamePipe, MessageComponent, RouterLink, TranslatePipe],
  template: `
    <base-message kind="error" [canRetry]="false" data-testid="missing-form"
                  [heading]="'xrmForm.noFormTitle' | translate" [text]="'xrmForm.noFormMessage' | translate: { name: (name() | entityName) }">
      <a class="btn" [routerLink]="listRoute()">{{ 'xrmForm.backToList' | translate }}</a>
    </base-message>
  `,
})
export class MissingFormPageComponent implements OnInit {
  /** The entity logical name the route named. */
  readonly name = input('');
  /** Passed by the router like any form's input; unused here. */
  readonly id = input<string | null>(null);

  ngOnInit(): void {
    console.error(`No form is available for entity "${this.name()}".`);
  }

  protected listRoute(): string[] {
    return entityListRoute(this.name());
  }
}
