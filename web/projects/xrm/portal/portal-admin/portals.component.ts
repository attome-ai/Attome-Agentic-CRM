import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, PageHeaderComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { NewPortalComponent } from './new-portal.component';
import { PortalComponent } from './portal.component';
import { type Portal, PortalsService } from './portals.service';

/** The web portals customers, partners and suppliers use; one of them at `?id=`. */
@Component({
  selector: 'xrm-portals',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, NewPortalComponent, PageHeaderComponent, PortalComponent, TranslatePipe],
  template: `
    @if (id(); as one) { <xrm-portal [id]="one" [tab]="tab()" [role]="role()" /> }
    @else {
      <section class="page-stack">
        <base-page-header [heading]="'portalAdmin.title' | translate" [lead]="'portalAdmin.lead' | translate">
          @if (found.value()?.length) { <button type="button" class="btn btn-primary" data-new (click)="adding.set(true)">{{ 'portalAdmin.new' | translate }}</button> }
        </base-page-header>
        <base-data-table testId="portals" sort="name" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="turn.set(turn() + 1)" [label]="'portalAdmin.title' | translate"
                         [emptyHeading]="'portalAdmin.none' | translate" [emptyText]="'portalAdmin.noneText' | translate">
          <button emptyAction type="button" class="btn btn-primary" data-new (click)="adding.set(true)">{{ 'portalAdmin.new' | translate }}</button>
        </base-data-table>
      </section>
      @if (adding()) { <xrm-new-portal (made)="open($event)" (closed)="adding.set(false)" /> }
    }
  `,
})
export class PortalsComponent {
  private readonly service = inject(PortalsService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly id = input<string>();
  readonly tab = input<string>();
  /** The role that is open on a portal's page. */
  readonly role = input<string>();

  protected readonly turn = signal(0);
  protected readonly adding = signal(false);
  protected readonly found = answerTo(() => (this.id() ? null : this.turn() + 1), () => this.service.all());
  protected readonly columns = computed<DataColumn<Portal>[]>(() => {
    const say = (key: string) => this.lang.translate(`portalAdmin.${key}`);
    return [
      { key: 'name', label: say('name'), link: row => `/xrm/admin/portals?id=${row.id}`, note: row => row.description },
      { key: 'keyword', label: say('address'), kind: 'code', value: row => `/p/${row.keyword}` },
      { key: 'portal_type', label: say('for'), value: row => say(`types.${row.portal_type}`), wideOnly: true },
      { key: 'is_enabled', label: say('state'), kind: 'status', value: row => say(row.is_enabled ? 'states.on' : 'states.off'), tone: row => (row.is_enabled ? 'good' : 'neutral') },
    ];
  });

  protected open(id: string): void {
    this.adding.set(false);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { id } });
  }
}
