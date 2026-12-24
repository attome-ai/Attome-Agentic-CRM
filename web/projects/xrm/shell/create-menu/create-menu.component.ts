import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { MenuComponent } from '@attome/base/ui';
import { MenuService } from '@attome/xrm/core/admin/data';
import { entityFormRoute } from '@attome/xrm/core/entity/data';

/**
 * "Create": a new record from any page. It offers the everyday record types
 * of the menu that this person may add, by work area, and stays away when
 * there are none.
 */
@Component({
  selector: 'xrm-create-menu',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MenuComponent, RouterLink, TranslatePipe],
  template: `
    @if (menu.creatable().length) {
      <base-menu [label]="'shell.create' | translate" [icon]="icon()" [buttonClass]="buttonClass()" panelClass="menu-columns" testId="create-menu">
        @for (group of menu.creatable(); track group.id) {
          <div class="menu-group" role="group" [attr.aria-label]="group.name">
            <p class="menu-title" aria-hidden="true">{{ group.name }}</p>
            @for (kind of group.kinds; track kind.entity) {
              <a role="menuitem" [routerLink]="form(kind.entity)" [attr.data-create]="kind.entity">{{ kind.name }}</a>
            }
          </div>
        }
      </base-menu>
    }
  `,
})
export class CreateMenuComponent {
  protected readonly menu = inject(MenuService);
  readonly icon = input('las la-plus');
  readonly buttonClass = input('btn');

  protected form(entity: string): string[] {
    return entityFormRoute(entity);
  }
}
