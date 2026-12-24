import { ChangeDetectionStrategy, Component, ViewEncapsulation, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import { ADMINISTRATION_ROUTE, HOME_ROUTE, MY_WORK_ROUTE, MenuService } from '@attome/xrm/core/admin/data';
import { AppSwitcherComponent } from '../app-switcher/app-switcher.component';
import { CreateMenuComponent } from '../create-menu/create-menu.component';
import { MenuTreeComponent } from '../menu-tree/menu-tree.component';
import { NotificationBellComponent } from '../notification-bell/notification-bell.component';

/**
 * A phone's way around: Home, My work, Create, Alerts and the whole menu,
 * under the thumb. It takes the place of the sidebar.
 *
 * Its styles reach the buttons inside the shared menu parts, so they are not
 * scoped; every rule starts at `.bottom-bar`.
 */
@Component({
  selector: 'xrm-bottom-bar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  imports: [
    RouterLink, TranslatePipe, AppSwitcherComponent, CreateMenuComponent, MenuTreeComponent, ModalComponent, NotificationBellComponent,
  ],
  styleUrls: ['./bottom-bar.component.css'],
  template: `
    <nav class="bottom-bar" [attr.aria-label]="'shell.quickLinks' | translate">
      <a class="bar-item" [routerLink]="home" [attr.aria-current]="at() === home ? 'page' : null">
        <i class="las la-home" aria-hidden="true"></i><span>{{ 'shell.home' | translate }}</span>
      </a>
      <a class="bar-item" [routerLink]="myWork" [attr.aria-current]="at() === myWork ? 'page' : null">
        <i class="las la-check-circle" aria-hidden="true"></i><span>{{ 'shell.myWork' | translate }}</span>
      </a>
      <xrm-create-menu icon="las la-plus-circle" buttonClass="bar-item" />
      <attome-notification-bell [inBar]="true" />
      <button type="button" class="bar-item" data-testid="menu-open" [attr.aria-expanded]="open()" (click)="open.set(true)">
        <i class="las la-bars" aria-hidden="true"></i><span>{{ 'shell.menu' | translate }}</span>
      </button>
    </nav>
    <base-modal [open]="open()" [side]="true" [heading]="'shell.menu' | translate" testId="menu-sheet" (closed)="open.set(false)">
      <xrm-app-switcher />
      <nav [attr.aria-label]="'shell.menu' | translate"><xrm-menu-tree (picked)="open.set(false)" /></nav>
      @if (menu.administration() && !menu.inAdministration()) {
        <a class="bar-administration" [routerLink]="administration" data-testid="menu-administration" (click)="open.set(false)">
          <i class="las la-cog" aria-hidden="true"></i>{{ 'shell.administration' | translate }}
        </a>
      }
    </base-modal>
  `,
})
export class BottomBarComponent {
  protected readonly menu = inject(MenuService);
  protected readonly home = HOME_ROUTE;
  protected readonly myWork = MY_WORK_ROUTE;
  protected readonly administration = ADMINISTRATION_ROUTE;
  readonly open = signal(false);
  protected readonly at = computed(() => this.menu.url().split('?')[0]);
}
