import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal } from '@angular/core';
import { LangService, MomentPipe, SdkService, TranslatePipe } from '@attome/base';
import { OutcomeComponent, PageHeaderComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

/** What a device waits for, as `GET /api/v1/oauth/device` returns it. */
interface Waiting {
  client_id: string;
  client_name: string;
  user_code: string;
  created_at: string;
  expires_at: string;
}

/** A typed code as the server keeps it: letters and digits only, in capitals. */
export function normaliseUserCode(code: string): string {
  return code.replace(/[^a-z0-9]/gi, '').toUpperCase();
}

/**
 * Signs in a device that cannot show the sign-in page itself (the command line,
 * the Outlook add-in, the Gmail add-on). It shows a code; its link opens this
 * page with that code (`?user_code=`), or a person types it.
 */
@Component({
  selector: 'xrm-device-approval',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MomentPipe, OutcomeComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack" data-testid="device-approval">
      <base-page-header [heading]="'deviceApproval.title' | translate" [lead]="'deviceApproval.lead' | translate" />
      <base-outcome [work]="work" />
      @if (waiting(); as one) {
        <div class="card" data-client>
          <h2>{{ 'deviceApproval.asks' | translate: { name: one.client_name } }}</h2>
          <dl class="facts">
            <dt>{{ 'deviceApproval.code' | translate }}</dt><dd><strong dir="ltr">{{ one.user_code }}</strong></dd>
            <dt>{{ 'deviceApproval.until' | translate }}</dt><dd>{{ one.expires_at | moment }}</dd>
          </dl>
          <p class="notice" data-tone="warning"><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'deviceApproval.warning' | translate }}</p>
          <div class="btn-row">
            <button type="button" class="btn btn-primary" data-approve [disabled]="work.busy()" (click)="decide(one, true)">{{ 'deviceApproval.approve' | translate }}</button>
            <button type="button" class="btn" data-deny [disabled]="work.busy()" (click)="decide(one, false)">{{ 'deviceApproval.deny' | translate }}</button>
          </div>
        </div>
      } @else if (!work.done()) {
        <form class="card field-stack" (submit)="$event.preventDefault(); asked.set(code() || null)">
          <div class="field">
            <label for="device-code">{{ 'deviceApproval.enterCode' | translate }}</label>
            <input id="device-code" dir="ltr" required maxlength="12" autocomplete="off" autocapitalize="characters" spellcheck="false" data-code [value]="typed()" (input)="typed.set($any($event.target).value)" />
            @if (unknown(); as text) { <p class="field-error" role="alert">{{ text }}</p> }
          </div>
          <div class="btn-row"><button type="submit" class="btn btn-primary" data-continue [disabled]="found.loading() || !code()">{{ 'deviceApproval.continue' | translate }}</button></div>
        </form>
      }
    </section>
  `,
  styles: `
    .card { max-inline-size: 32rem; }
    .facts, .notice { margin-block-end: 1rem; }
    input { max-inline-size: 16rem; font-size: var(--text-title); letter-spacing: .15em; text-transform: uppercase; }
  `,
})
export class DeviceApprovalComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  /** The code the device's link carries. */
  readonly user_code = input<string>();

  protected readonly typed = linkedSignal(() => this.user_code() ?? '');
  protected readonly code = computed(() => normaliseUserCode(this.typed()));
  /** The code that is looked up: which device it belongs to. */
  protected readonly asked = linkedSignal<string | null>(() => normaliseUserCode(this.user_code() ?? '') || null);
  protected readonly found = answerTo(() => this.asked(), user_code => this.sdk.get<Waiting>('/api/v1/oauth/device', { query: { user_code } }));
  protected readonly waiting = computed(() => (this.asked() && !this.found.error() ? this.found.value() : null));
  protected readonly unknown = computed(() => (this.found.problem()?.status === 404 ? this.lang.translate('deviceApproval.notFound') : this.found.error()));
  protected readonly work = pageWork();

  protected async decide(one: Waiting, approve: boolean): Promise<void> {
    await this.work.run(this.sdk.post('/api/v1/oauth/device/approve', { body: { user_code: normaliseUserCode(one.user_code), approve } }), this.lang.translate(approve ? 'deviceApproval.approved' : 'deviceApproval.denied'));
    // A code works once: whether it was used now or had run out, there is nothing left to answer.
    this.typed.set('');
    this.asked.set(null);
  }
}
