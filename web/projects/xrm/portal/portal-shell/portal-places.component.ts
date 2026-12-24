import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { ForumComponent } from '@attome/xrm/portal/community';
import { StoreComponent } from '@attome/xrm/portal/store';

import { PortalSiteService } from './portal-site.service';

/** The members' shop in a portal (`/p/:keyword/shop`, F7-T2); it loads when somebody opens it. */
@Component({
  selector: 'xrm-portal-shop',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, StoreComponent, TranslatePipe],
  template: `
    @defer (on immediate) { <xrm-portal-store [keyword]="site.keyword()!" (signedOut)="site.first('login')" /> }
    @placeholder { <div class="card"><base-message kind="loading" [rows]="5" /></div> }
    @error { <div class="card"><base-message kind="empty" [heading]="'pageRuntime.componentFailed' | translate" /></div> }
  `,
})
export class PortalShopComponent {
  protected readonly site = inject(PortalSiteService);
}

/** A portal's community (`/p/:keyword/community`, G13-T2); it loads when somebody opens it. */
@Component({
  selector: 'xrm-portal-community',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ForumComponent, MessageComponent, TranslatePipe],
  template: `
    @defer (on immediate) { <xrm-portal-forum [keyword]="site.keyword()!" (signedOut)="site.first('login')" /> }
    @placeholder { <div class="card"><base-message kind="loading" [rows]="5" /></div> }
    @error { <div class="card"><base-message kind="empty" [heading]="'pageRuntime.componentFailed' | translate" /></div> }
  `,
})
export class PortalCommunityComponent {
  protected readonly site = inject(PortalSiteService);
}
