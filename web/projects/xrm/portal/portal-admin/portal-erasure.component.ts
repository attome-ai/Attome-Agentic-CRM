import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, type DataColumn, DataTableComponent, OutcomeComponent, RowActionsDirective, type Tone, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';

import { type ErasureRequest, PORTAL_PERSON, PortalsService } from './portals.service';

const SIZE = 50;
const TONES: Record<ErasureRequest['status'], Tone> = { open: 'warning', completed: 'good', rejected: 'neutral' };

/** What people of a portal asked to be forgotten; the open ones stand first. */
@Component({
  selector: 'xrm-portal-erasure',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, OutcomeComponent, RecordNameComponent, RowActionsDirective, TranslatePipe],
  template: `
    <p class="muted">{{ 'portalAdmin.erasure.lead' | translate }}</p>
    <base-outcome [work]="work" />
    <base-data-table testId="portal-erasure" [columns]="columns()" [rows]="found.value()?.items" [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="size" (turned)="page.set($event)" [error]="found.error()" (retry)="reload()"
                     [label]="'portalAdmin.tab.erasure' | translate" [emptyHeading]="'portalAdmin.erasure.none' | translate" [emptyText]="'portalAdmin.erasure.noneText' | translate">
      <ng-template [baseCell]="found.value()?.items" column="who" let-row><xrm-record-name [entity]="person" [id]="row.webportal_user_id" /></ng-template>
      <ng-template [baseCell]="found.value()?.items" column="by" let-row>@if (row.handled_by) { <xrm-record-name [id]="row.handled_by" /> } @else { — }</ng-template>
      <ng-template [baseRowActions]="found.value()?.items" let-row>
        @if (row.status === 'open') {
          <button type="button" class="btn btn-sm btn-danger" [attr.data-erase]="row.id" [disabled]="work.busy()" (click)="erase(row)">{{ 'portalAdmin.erasure.erase' | translate }}</button>
          <button type="button" class="btn-text" [attr.data-turn-down]="row.id" [disabled]="work.busy()" (click)="turnDown(row)">{{ 'portalAdmin.erasure.turnDown' | translate }}</button>
        }
      </ng-template>
    </base-data-table>
  `,
  styles: ':host { display: grid; gap: .75rem; } p { margin: 0; }',
})
export class PortalErasureComponent {
  private readonly service = inject(PortalsService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);

  readonly portal = input.required<string>();

  protected readonly person = PORTAL_PERSON;
  protected readonly size = SIZE;
  protected readonly page = signal(1);
  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ portal: this.portal(), page: this.page(), turn: this.turn() }), ({ portal, page }) => this.service.erasures(portal, page, SIZE));
  protected readonly work = pageWork(() => this.reload());
  protected readonly columns = computed<DataColumn<ErasureRequest>[]>(() => [
    { key: 'who', label: this.say('who') },
    { key: 'requested_at', label: this.say('asked'), kind: 'moment' },
    { key: 'status', label: this.lang.translate('portalAdmin.state'), kind: 'status', value: row => this.say(`states.${row.status}`), tone: row => TONES[row.status] },
    { key: 'handled_at', label: this.say('answered'), kind: 'moment', wideOnly: true },
    { key: 'by', label: this.say('by'), wideOnly: true },
  ]);

  protected reload(): void { this.turn.update(turn => turn + 1); }
  private say(key: string): string { return this.lang.translate(`portalAdmin.erasure.${key}`); }

  protected async erase({ webportal_user_id }: ErasureRequest): Promise<void> {
    const sure = await this.dialogs.confirm({ title: this.say('eraseTitle'), message: this.lang.translate('portalAdmin.people.eraseAsk'), confirmText: this.say('erase'), cancelText: this.lang.translate('work.keep'), variant: 'danger' });
    if (sure) await this.work.run(this.service.erase(this.portal(), webportal_user_id), this.say('erased'));
  }

  protected async turnDown({ id }: ErasureRequest): Promise<void> {
    const sure = await this.dialogs.confirm({ title: this.say('turnDownTitle'), message: this.say('turnDownAsk'), confirmText: this.say('turnDown'), cancelText: this.lang.translate('work.keep'), variant: 'warning' });
    if (sure) await this.work.run(this.service.turnDown(this.portal(), id), this.say('turnedDown'));
  }
}
