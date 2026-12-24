import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { ADMINISTRATION_ROUTE, HOME_ROUTE, MenuService } from '@attome/xrm/core/admin/data';
import { AppSwitcherComponent } from '../app-switcher/app-switcher.component';
import { BrandMarkComponent } from '../brand-mark/brand-mark.component';
import { MenuTreeComponent } from '../menu-tree/menu-tree.component';

/** Where this browser keeps whether only the icons show. */
const STRIP_KEY = 'attome.menu.strip';

/**
 * The menu along the start of the window: the company's name, the app picker
 * where there are apps, the areas, and Administration at the foot. It folds to
 * a strip of icons and stays the way it was left. A phone has no sidebar; its
 * bottom bar opens the same menu.
 */
@Component({
  selector: 'xrm-shell-sidebar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, TranslatePipe, AppSwitcherComponent, BrandMarkComponent, MenuTreeComponent],
  styleUrls: ['./shell-sidebar.component.css'],
  templateUrl: './shell-sidebar.component.html',
})
export class ShellSidebarComponent {
  protected readonly menu = inject(MenuService);
  protected readonly administrationRoute = ADMINISTRATION_ROUTE;
  protected readonly homeRoute = HOME_ROUTE;
  readonly strip = signal(this.keptStrip());

  fold(strip: boolean): void {
    this.strip.set(strip);
    try {
      localStorage.setItem(STRIP_KEY, strip ? '1' : '0');
    } catch {
      // Storage unavailable: it is remembered for this visit only.
    }
  }

  private keptStrip(): boolean {
    try {
      return localStorage.getItem(STRIP_KEY) === '1';
    } catch {
      return false;
    }
  }
}
