import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { MessageComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { FeatureFlagsService } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { switchMap, throwError } from 'rxjs';


/** A page whose feature is switched off: what the feature is good for, and the button that turns it on for everybody. */
@Component({
  selector: 'xrm-switched-off',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, OutcomeComponent, TranslatePipe],
  template: `
    <base-outcome [work]="work" />
    <div class="card">
      <base-message kind="empty" icon="las la-toggle-off" [heading]="heading()" [text]="text()">
        @if (may()) { <button type="button" class="btn btn-primary" data-turn-on [disabled]="work.busy()" (click)="turnOn()">{{ 'switchedOff.turnOn' | translate }}</button> }
        @else { <p class="muted">{{ 'switchedOff.ask' | translate }}</p> }
      </base-message>
    </div>
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class SwitchedOffComponent {
  private readonly flags = inject(FeatureFlagsService);
  private readonly access = inject(AccessService);

  readonly feature = input.required<string>();
  readonly heading = input.required<string>();
  readonly text = input.required<string>();

  private readonly rights = answerTo(() => 1, () => this.access.ready());
  protected readonly may = computed(() => !this.rights.loading() && this.access.hasPrivilege('admin.deployment'));
  /** The page underneath shows itself once the feature is on. */
  protected readonly work = pageWork(() => this.flags.refresh().subscribe({ error: () => undefined }));

  protected async turnOn(): Promise<void> {
    await this.work.run(this.flags.listAdmin().pipe(switchMap(({ items }) => {
      const found = items.find(one => one.key === this.feature());
      return found ? this.flags.putAdmin(found.key, { ...found.policy, deployment: true, percentage: null }) : throwError(() => new Error(this.feature()));
    })));
  }
}
