import { ChangeDetectionStrategy, Component, computed, inject, input, model } from '@angular/core';
import { AuthService, LangService, SdkService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { OutcomeComponent, StatusComponent, pageWork } from '@attome/base/ui';

/**
 * Whether an account can be used, and switching it off and on again. That is not
 * saved with the form: it also signs its person out everywhere and stops their API keys.
 */
@Component({
  selector: 'xrm-account-status',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OutcomeComponent, StatusComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <base-outcome [work]="work" />
    <section class="card" aria-labelledby="account-status">
      <div class="section-header">
        <h2 id="account-status">{{ 'userForm.status.title' | translate }}</h2>
        <base-status data-status [tone]="active() ? 'good' : 'neutral'" [label]="(active() ? 'usersList.active' : 'usersList.off') | translate" />
      </div>
      <p>{{ (active() ? 'userForm.status.on' : 'userForm.status.off') | translate }}</p>
      @if (active() && mine()) { <p class="hint" data-mine>{{ 'userForm.status.mine' | translate }}</p> }
      <button type="button" data-toggle [class]="active() ? 'btn btn-danger' : 'btn btn-primary'" [disabled]="work.busy() || (active() && mine())" (click)="toggle()">
        {{ (active() ? 'userForm.status.switchOff' : 'userForm.status.switchOn') | translate }}
      </button>
    </section>
  `,
  styles: `.btn { margin-block-start: .75rem; }`,
})
export class AccountStatusComponent {
  private readonly sdk = inject(SdkService);
  private readonly auth = inject(AuthService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);

  readonly userId = input.required<string>();
  readonly active = model.required<boolean>();
  protected readonly mine = computed(() => this.auth.userId() === this.userId());
  protected readonly work = pageWork();

  protected async toggle(): Promise<void> {
    const on = !this.active();
    const say = (key: string) => this.lang.translate(`userForm.status.${key}`);
    const sure = await this.dialogs.confirm(on
      ? { title: say('onTitle'), message: say('onAsk'), confirmText: say('switchOn'), cancelText: this.lang.translate('work.keep') }
      : { title: say('offTitle'), message: say('offAsk'), confirmText: say('switchOff'), cancelText: this.lang.translate('work.keep'), variant: 'danger' });
    if (!sure) return;
    const done = await this.work.run(this.sdk.post<void>(`/api/v1/admin/security/users/${this.userId()}/${on ? 'enable' : 'disable'}`, { body: {} }), say(on ? 'isOn' : 'isOff'));
    if (done) this.active.set(on);
  }
}
