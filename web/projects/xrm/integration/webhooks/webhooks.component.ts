import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, PageHeaderComponent, SecretOnceComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

import { WebhookFormComponent } from './webhook-form.component';
import { secretParts } from './webhook-secret';
import { WebhookComponent } from './webhook.component';
import { type Webhook, type WebhookSecret, WebhooksService } from './webhooks.service';

const PAGE = '/xrm/admin/webhooks';

/** The other systems that are told when records change here; one of them at `?id=`. */
@Component({
  selector: 'xrm-webhooks',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, PageHeaderComponent, SecretOnceComponent, TranslatePipe, WebhookComponent, WebhookFormComponent],
  template: `
    @if (id(); as one) { <xrm-webhook [id]="one" [state]="state()" /> }
    @else {
      <section class="page-stack">
        <base-page-header [heading]="'webhooksPage.title' | translate" [lead]="'webhooksPage.lead' | translate">
          @if (found.value()?.length) { <button type="button" class="btn btn-primary" data-new (click)="adding.set(true)">{{ 'webhooksPage.new' | translate }}</button> }
        </base-page-header>
        <base-data-table testId="webhooks" sort="name" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="turn.set(turn() + 1)" [label]="'webhooksPage.title' | translate"
                         [emptyHeading]="'webhooksPage.none' | translate" [emptyText]="'webhooksPage.noneText' | translate">
          <button emptyAction type="button" class="btn btn-primary" data-new (click)="adding.set(true)">{{ 'webhooksPage.new' | translate }}</button>
        </base-data-table>
      </section>
      @if (adding()) { <xrm-webhook-form (created)="made($event)" (closed)="adding.set(false)" /> }
      @if (secret(); as now) { <base-secret-once [heading]="'webhooksPage.secret.title' | translate" [lead]="'webhooksPage.secret.lead' | translate" [parts]="parts(now)" (closed)="open(now.id)" /> }
    }
  `,
})
export class WebhooksComponent {
  private readonly service = inject(WebhooksService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly id = input<string>();
  /** Only the calls that stand like this. */
  readonly state = input<string>();

  protected readonly turn = signal(0);
  protected readonly adding = signal(false);
  /** The new webhook's secret, until it is put away. */
  protected readonly secret = signal<WebhookSecret | null>(null);
  protected readonly found = answerTo(() => (this.id() ? null : this.turn() + 1), () => this.service.list());
  protected readonly columns = computed<DataColumn<Webhook>[]>(() => {
    const say = (key: string) => this.lang.translate(`webhooksPage.${key}`);
    return [
      { key: 'name', label: say('name'), link: row => `${PAGE}?id=${row.id}` },
      { key: 'target_url', label: say('address'), kind: 'code' },
      { key: 'owner_ref', label: say('owner'), value: row => this.names.record(PERSON, row.owner_ref), wideOnly: true },
      { key: 'is_active', label: say('state'), kind: 'status', value: row => say(row.is_active ? 'on' : 'off'), tone: row => (row.is_active ? 'good' : 'neutral') },
    ];
  });

  protected parts(secret: WebhookSecret) { return secretParts(secret, this.lang); }
  protected made(secret: WebhookSecret): void {
    this.adding.set(false);
    this.secret.set(secret);
  }
  protected open(id: string): void {
    this.secret.set(null);
    this.turn.update(turn => turn + 1);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { id } });
  }
}
