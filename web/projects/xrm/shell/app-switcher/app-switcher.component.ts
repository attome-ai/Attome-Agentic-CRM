import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { MenuComponent } from '@attome/base/ui';
import { AppContextService, AvailableApp, menuLabel } from '@attome/xrm/core/admin/data';

/**
 * Picks the app the menu shows (M65, D-467). An app only changes the menu;
 * it never decides what somebody may open. One with a menu of its own also
 * opens the page its people start with. A deployment without apps shows no
 * picker.
 */
@Component({
  selector: 'xrm-app-switcher',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MenuComponent, TranslatePipe],
  template: `
    @if (context.apps().length) {
      <base-menu [label]="nameOf(context.selectedApp()) || ('shell.allApps' | translate)" [icon]="icon(context.selectedApp()?.icon)"
                 buttonClass="btn app-button" align="start" testId="app-switcher">
        <button type="button" role="menuitemradio" [attr.aria-checked]="!context.selectedApp()" (click)="context.select(null)">
          <i class="las la-th-large" aria-hidden="true"></i>{{ 'shell.allApps' | translate }}
        </button>
        @for (app of context.apps(); track app.id) {
          <button type="button" role="menuitemradio" [attr.aria-checked]="context.selectedApp()?.id === app.id" (click)="context.open(app)">
            <i [class]="icon(app.icon)" aria-hidden="true"></i>{{ nameOf(app) }}
          </button>
        }
      </base-menu>
    }
  `,
  styles: [`
    :host { display: block; }
    base-menu { display: flex; }
    base-menu ::ng-deep .app-button { flex: 1; min-inline-size: 0; justify-content: flex-start; }
    base-menu ::ng-deep .app-button > span { flex: 1; min-inline-size: 0; overflow: hidden; text-align: start; text-overflow: ellipsis; }
  `],
})
export class AppSwitcherComponent {
  protected readonly context = inject(AppContextService);
  private readonly lang = inject(LangService);

  protected nameOf(app: AvailableApp | null): string { return app ? menuLabel(app.name, this.lang.current()) : ''; }

  protected icon(name: string | undefined): string {
    return name || 'las la-th-large';
  }
}
