import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { MasterDataService } from '@attome/xrm/core/admin/governance/master-data';
import { answerTo } from '@attome/xrm/core/query/data';

import { FindByNumberComponent } from './find-by-number.component';
import { HeldVersionsComponent } from './held-versions.component';

/** Records that several systems send, of which one trusted version is kept: find one by its number elsewhere, and decide about what did not fit (docs/master-data.md). */
@Component({
  selector: 'xrm-master-data-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FindByNumberComponent, HeldVersionsComponent, MessageComponent, PageHeaderComponent, RouterLink, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'masterPage.title' | translate" [lead]="'masterPage.lead' | translate" />
      @if (types.value(); as found) {
        @if (found.items.length) {
          <xrm-find-by-number [types]="found.items" />
          <h2>{{ 'masterPage.waiting' | translate }}</h2>
          <xrm-held-versions />
        } @else {
          <base-message kind="empty" [heading]="'masterPage.none' | translate" [text]="'masterPage.noneText' | translate">
            <a class="btn btn-primary" routerLink="/xrm/admin/governance-domains">{{ 'masterPage.domains' | translate }}</a>
          </base-message>
        }
      } @else if (types.error(); as text) {
        <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" />
      } @else {
        <base-message kind="loading" [rows]="6" />
      }
    </section>
  `,
})
export class MasterDataPageComponent {
  private readonly master = inject(MasterDataService);
  protected readonly turn = signal(0);
  protected readonly types = answerTo(() => this.turn() + 1, () => this.master.types());
}
