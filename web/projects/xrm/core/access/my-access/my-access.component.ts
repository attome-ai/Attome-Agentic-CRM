import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { MayDoComponent } from '@attome/xrm/core/shipped-names';

interface Me { is_admin: boolean; privileges: string[] }

/** What the signed-in person may do, in words. */
@Component({
  selector: 'xrm-my-access',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MayDoComponent, MessageComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'myAccess.title' | translate" [lead]="'myAccess.lead' | translate" />
      @if (me.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
      @else if (me.value(); as now) {
        <xrm-may-do [codes]="now.privileges" [everything]="now.is_admin ? ('myAccess.administrator' | translate) : ''" [none]="'myAccess.none' | translate" [noneText]="'myAccess.noneHint' | translate" />
      } @else { <base-message kind="loading" /> }
    </section>
  `,
})
export class MyAccessComponent {
  private readonly sdk = inject(SdkService);
  protected readonly turn = signal(1);
  protected readonly me = answerTo(() => this.turn(), () => this.sdk.get<Me>('/api/v1/admin/security/whoami'));
}
