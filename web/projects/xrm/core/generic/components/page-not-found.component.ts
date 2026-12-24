import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CommandRegistry, TranslatePipe } from '@attome/base';
import { PageHeaderComponent } from '@attome/base/ui';

/** What an address inside the app shows when no page answers it: that, the search, and the way home. */
@Component({
  selector: 'xrm-page-not-found',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PageHeaderComponent, RouterLink, TranslatePipe],
  template: `
    <div class="page-stack" data-testid="page-not-found">
      <base-page-header [heading]="'pageNotFound.title' | translate" [lead]="'pageNotFound.text' | translate" />
      <div class="btn-row">
        <button type="button" class="btn" (click)="commands.openPalette()"><i class="las la-search" aria-hidden="true"></i>{{ 'pageNotFound.search' | translate }}</button>
        <a class="btn btn-primary" routerLink="/xrm/dashboard">{{ 'pageNotFound.home' | translate }}</a>
      </div>
    </div>
  `,
})
export class PageNotFoundComponent {
  protected readonly commands = inject(CommandRegistry);
}
