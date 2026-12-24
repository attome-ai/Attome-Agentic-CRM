import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, PageHeaderComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { ConnectNumberComponent } from './connect-number.component';
import { WhatsAppNumberComponent } from './whatsapp-number.component';
import { type WhatsAppNumber, WhatsAppService } from './whatsapp.service';

/** The WhatsApp numbers customers can write to; one of them at `?id=`. */
@Component({
  selector: 'xrm-whatsapp',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConnectNumberComponent, DataTableComponent, PageHeaderComponent, TranslatePipe, WhatsAppNumberComponent],
  template: `
    @if (id(); as one) { <xrm-whatsapp-number [id]="one" [template]="template()" /> }
    @else {
      <section class="page-stack">
        <base-page-header [heading]="'whatsapp.title' | translate" [lead]="'whatsapp.lead' | translate">
          @if (found.value()?.length) { <button type="button" class="btn btn-primary" data-connect (click)="connecting.set(true)">{{ 'whatsapp.connect' | translate }}</button> }
        </base-page-header>
        <base-data-table testId="whatsapp-numbers" sort="name" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="turn.set(turn() + 1)" [label]="'whatsapp.numbers' | translate"
                         [emptyHeading]="'whatsapp.none' | translate" [emptyText]="'whatsapp.noneText' | translate">
          <button emptyAction type="button" class="btn btn-primary" data-connect (click)="connecting.set(true)">{{ 'whatsapp.connect' | translate }}</button>
        </base-data-table>
      </section>
      @if (connecting()) { <xrm-connect-number (saved)="open($event)" (closed)="connecting.set(false)" /> }
    }
  `,
})
export class WhatsAppComponent {
  private readonly service = inject(WhatsAppService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly id = input<string>();
  /** The template that is open on a number's page. */
  readonly template = input<string>();

  protected readonly turn = signal(0);
  protected readonly connecting = signal(false);
  protected readonly found = answerTo(() => (this.id() ? null : this.turn() + 1), () => this.service.numbers());
  protected readonly columns = computed<DataColumn<WhatsAppNumber>[]>(() => {
    const say = (key: string) => this.lang.translate(`whatsapp.${key}`);
    return [
      { key: 'name', label: say('name'), link: row => `/xrm/admin/whatsapp?id=${row.id}` },
      { key: 'phone_number_id', label: say('phone'), kind: 'code' },
      { key: 'templates', label: say('templates'), kind: 'number' },
      { key: 'synced_at', label: say('fetched'), kind: 'ago', wideOnly: true },
    ];
  });

  protected open(id: string): void {
    this.connecting.set(false);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { id } });
  }
}
