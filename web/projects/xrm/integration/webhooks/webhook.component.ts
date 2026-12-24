import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CopyComponent, MenuComponent, MessageComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, SecretOnceComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, PERSON, RecordNameComponent } from '@attome/xrm/core/shipped-names';

import { WebhookDeliveriesComponent } from './webhook-deliveries.component';
import { WebhookFormComponent } from './webhook-form.component';
import { secretParts } from './webhook-secret';
import { CHANGES, type WebhookSecret, WebhooksService } from './webhooks.service';

const LIST = '/xrm/admin/webhooks';

/** One webhook: when it is called, with what, and how its calls went. */
@Component({
  selector: 'xrm-webhook',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CopyComponent, MenuComponent, MessageComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, RecordNameComponent, SecretOnceComponent, TranslatePipe, WebhookDeliveriesComponent, WebhookFormComponent],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="found.value()?.name ?? ('webhooksPage.one' | translate)" [crumb]="'webhooksPage.title' | translate" [crumbLink]="list">
        @if (found.value(); as now) { <span titleNote class="chip" data-now [attr.data-tone]="now.is_active ? 'good' : 'neutral'">{{ (now.is_active ? 'webhooksPage.on' : 'webhooksPage.off') | translate }}</span> }
        @if (found.value()) {
          <button type="button" class="btn" data-change (click)="open.set('form')">{{ 'webhooksPage.edit' | translate }}</button>
          <button type="button" class="btn" data-test [disabled]="work.busy()" (click)="test()">{{ 'webhooksPage.test' | translate }}</button>
          <base-menu icon="las la-ellipsis-h" [label]="'ui.moreActions' | translate" testId="webhook-more">
            <button type="button" role="menuitem" data-turn (click)="turnTo(!found.value()!.is_active)">{{ (found.value()!.is_active ? 'webhooksPage.turnOff' : 'webhooksPage.turnOn') | translate }}</button>
            <button type="button" role="menuitem" data-again (click)="open.set('again')">{{ 'webhooksPage.again.menu' | translate }}</button>
            <button type="button" role="menuitem" data-renew (click)="renew()">{{ 'webhooksPage.secret.renew' | translate }}</button>
            <hr role="separator" />
            <button type="button" role="menuitem" class="danger" data-delete (click)="drop()">{{ 'webhooksPage.delete' | translate }}</button>
          </base-menu>
        }
      </base-page-header>
      <base-outcome [work]="work" />
      @if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
      @else if (found.value(); as now) {
        @if (stopped(); as text) {
          <p class="notice" data-tone="warning" data-stopped><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ text }}<button type="button" class="btn btn-sm" [disabled]="work.busy()" (click)="turnTo(true)">{{ 'webhooksPage.turnOn' | translate }}</button></p>
        }
        <section class="card">
          <dl class="facts">
            <dt>{{ 'webhooksPage.address' | translate }}</dt><dd><code dir="ltr">{{ now.target_url }}</code>@if (now.target_url; as address) {&ngsp;<base-copy [text]="address" /> }</dd>
            <dt>{{ 'webhooksPage.when' | translate }}</dt><dd data-when>{{ when() }}</dd>
            @if (now.filter_event_names?.length) { <dt>{{ 'webhooksPage.events' | translate }}</dt><dd><code dir="ltr">{{ now.filter_event_names!.join(', ') }}</code></dd> }
            <dt>{{ 'webhooksPage.types' | translate }}</dt><dd data-types>{{ about() }}</dd>
            <dt>{{ 'webhooksPage.carries' | translate }}</dt><dd>{{ 'webhooksPage.shapes.' + now.payload_shape | translate }}</dd>
            <dt>{{ 'webhooksPage.owner' | translate }}</dt><dd><xrm-record-name link [entity]="person" [id]="now.owner_ref" /></dd>
            <dt>{{ 'webhooksPage.failing' | translate }}</dt><dd>{{ 'webhooksPage.upTo' | translate: { count: now.max_attempts, n: format.number(now.max_attempts) } }}</dd>
            @if (now.ordered) { <dt>{{ 'webhooksPage.order' | translate }}</dt><dd>{{ 'webhooksPage.ordered' | translate }}</dd> }
            @if (now.target_auth_header) { <dt>{{ 'webhooksPage.header' | translate }}</dt><dd><code dir="ltr">{{ now.target_auth_header }}</code></dd> }
          </dl>
        </section>
        <h2>{{ 'webhooksPage.calls' | translate }}</h2>
        <xrm-webhook-deliveries [webhook]="id()" [state]="state()" [turn]="sent()" />
      } @else { <base-message kind="loading" /> }
    </section>
    @switch (open()) {
      @case ('form') { @if (found.value(); as now) { <xrm-webhook-form [webhook]="now" (saved)="open.set(null); work.done.set(say('saved')); reload()" (closed)="open.set(null)" /> } }
      @case ('again') {
        <base-modal testId="send-again" [open]="true" [heading]="'webhooksPage.again.title' | translate" [lead]="'webhooksPage.again.lead' | translate" (closed)="open.set(null)">
          <form id="send-again" class="field-stack" (submit)="$event.preventDefault(); again(since.value)">
            <label class="field"><span>{{ 'webhooksPage.again.from' | translate }}</span><input #since type="datetime-local" required data-since [max]="nowInput" /></label>
          </form>
          <ng-container modalActions>
            <button type="button" class="btn" (click)="open.set(null)">{{ 'work.keep' | translate }}</button>
            <button type="submit" form="send-again" class="btn btn-primary" [disabled]="work.busy()">{{ 'webhooksPage.again.do' | translate }}</button>
          </ng-container>
        </base-modal>
      }
    }
    @if (secret(); as now) { <base-secret-once [heading]="'webhooksPage.secret.title' | translate" [lead]="'webhooksPage.secret.lead' | translate" [parts]="parts(now)" (closed)="secret.set(null)" /> }
  `,
})
export class WebhookComponent {
  private readonly service = inject(WebhooksService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly types = inject(EntityNames);
  private readonly router = inject(Router);
  protected readonly format = inject(LocalFormat);

  readonly id = input.required<string>();
  /** Only the calls that stand like this. */
  readonly state = input<string>();

  protected readonly list = LIST;
  protected readonly person = PERSON;
  protected readonly nowInput = this.format.toInput(new Date().toISOString());
  private readonly turn = signal(0);
  /** Goes up with every call that was set off here. */
  protected readonly sent = signal(0);
  protected readonly open = signal<'form' | 'again' | null>(null);
  protected readonly secret = signal<WebhookSecret | null>(null);
  protected readonly found = answerTo(() => ({ id: this.id(), turn: this.turn() }), ({ id }) => this.service.read(id));
  protected readonly work = pageWork();

  protected readonly when = computed(() => {
    const only = this.found.value()?.filter_operations;
    return only ? this.format.list(CHANGES.filter(one => only.includes(one)).map(one => this.say(`changes.${one}`)), true) : this.say('always');
  });
  protected readonly about = computed(() => {
    const only = this.found.value()?.filter_entity_logicalnames;
    return only ? this.format.list(only.map(type => this.types.label(type))) : this.say('everyType');
  });
  /** That it was switched off by itself, and why. */
  protected readonly stopped = computed(() => {
    const now = this.found.value();
    if (!now?.paused_at) return null;
    const [, good, all] = /^(\d+) of the last (\d+) /.exec(now.paused_reason ?? '') ?? [];
    const when = this.format.moment(now.paused_at);
    return all ? this.say('stoppedAfter', { when, good: this.format.number(+good), all: this.format.number(+all) }) : this.say('stopped', { when });
  });

  protected say(key: string, params?: Record<string, unknown>): string { return this.lang.translate(`webhooksPage.${key}`, params); }
  protected parts(secret: WebhookSecret) { return secretParts(secret, this.lang); }
  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected async test(): Promise<void> {
    if (await this.work.run(this.service.test(this.id()), this.say('testSent'))) this.sent.update(turn => turn + 1);
  }

  protected async turnTo(is_active: boolean): Promise<void> {
    const now = this.found.value();
    if (!now || (!is_active && !await this.sure('turnOff', now.name, 'warning'))) return;
    await this.work.run(this.service.change(now, { is_active }), this.say(is_active ? 'turnedOn' : 'turnedOff'));
    this.reload();
  }

  protected async again(since: string): Promise<void> {
    const from = this.format.fromInput(since);
    if (!from) return;
    this.open.set(null);
    const said = ({ queued }: { queued: number }) => this.say('again.done', { count: queued, n: this.format.number(queued) });
    if (await this.work.run(this.service.sendAgain(this.id(), from), said)) this.sent.update(turn => turn + 1);
  }

  protected async renew(): Promise<void> {
    if (!await this.sure('secret.renew', this.found.value()?.name ?? '', 'warning')) return;
    const done = await this.work.run(this.service.renewSecret(this.id()));
    if (done) this.secret.set(done.answer);
    this.reload();
  }

  protected async drop(): Promise<void> {
    if (await this.sure('delete', this.found.value()?.name ?? '', 'danger') && await this.work.run(this.service.remove(this.id()))) void this.router.navigateByUrl(LIST);
  }

  private sure(what: string, name: string, variant: 'warning' | 'danger'): Promise<boolean> {
    return this.dialogs.confirm({ title: this.say(`${what}Title`, { name }), message: this.say(`${what}Ask`), confirmText: this.say(what), cancelText: this.lang.translate('work.keep'), variant });
  }
}
