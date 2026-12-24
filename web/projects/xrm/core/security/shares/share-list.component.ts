import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, OutcomeComponent, pageWork, RowActionsDirective } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, PERSON, RecordNames } from '@attome/xrm/core/shipped-names';
import type { Observable } from 'rxjs';

import { type EntityDefaultShareItem, type RecordShareItem, SecurityAdminService } from '../security-admin.service';
import { HandOverComponent } from './hand-over.component';
import { ShareDialogComponent } from './share-dialog.component';

type Share = RecordShareItem | EntityDefaultShareItem;
const TONES: Record<string, string> = { view: 'info', action: 'good', deny: 'danger' };

/** Who was let at one record, or at every record of a type, besides what their roles allow. */
@Component({
  selector: 'xrm-share-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, HandOverComponent, OutcomeComponent, RowActionsDirective, ShareDialogComponent, TranslatePipe],
  template: `
    <div class="section-header"><h2>{{ name() }}</h2>
      <div class="btn-row-inline">
        @if (record()) { <button type="button" class="btn" data-open-hand-over (click)="handing.set(true)">{{ 'recordShares.handOver' | translate }}</button> }
        @if (found.value()?.length) { <button type="button" class="btn btn-primary" data-open-share (click)="sharing.set(true)">{{ 'recordShares.share' | translate }}</button> }
      </div>
    </div>
    <base-outcome [work]="work" />
    <base-data-table testId="shares" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="reload()" [label]="'recordShares.title' | translate"
                     [emptyHeading]="(record() ? 'recordShares.none' : 'recordShares.noneType') | translate" [emptyText]="'recordShares.noneText' | translate">
      <button emptyAction type="button" class="btn btn-primary" data-open-share (click)="sharing.set(true)">{{ 'recordShares.share' | translate }}</button>
      <ng-template [baseRowActions]="found.value()" let-row><button type="button" class="btn-text" [attr.data-take]="row.id" [disabled]="work.busy()" (click)="take(row)">{{ 'recordShares.take' | translate }}</button></ng-template>
    </base-data-table>
    @if (sharing()) { <xrm-share-dialog [entity]="entity()" [record]="record()" [lead]="name()" (shared)="ended('shared')" (closed)="sharing.set(false)" /> }
    @if (handing() && record(); as id) { <xrm-hand-over [entity]="entity()" [record]="id" [name]="name()" (handed)="ended('handed')" (closed)="handing.set(false)" /> }
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class ShareListComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly records = inject(RecordNames);
  private readonly types = inject(EntityNames);

  readonly entity = input.required<string>();
  /** One record; without it what holds for every record of the type. */
  readonly record = input<string | null>(null);

  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ entity: this.entity(), record: this.record(), turn: this.turn() }),
    ({ entity, record }): Observable<Share[]> => (record ? this.service.listRecordShares(entity, record) : this.service.listEntityDefaultShares(entity)));
  protected readonly name = computed(() => {
    const id = this.record();
    return id ? this.records.record(this.entity(), id) || this.lang.translate('names.record') : this.types.label(this.entity());
  });
  protected readonly sharing = signal(false);
  protected readonly handing = signal(false);
  protected readonly work = pageWork(() => this.reload());
  protected readonly columns = computed<DataColumn<Share>[]>(() => {
    const say = (key: string) => this.lang.translate(`recordShares.${key}`);
    return [
      { key: 'who', label: say('who'), value: share => this.whoIs(share), note: share => say(share.principal_type === 'team' ? 'team' : 'person') },
      { key: 'capability', label: say('may'), kind: 'status', value: share => say(`capability.${share.capability}`), tone: share => TONES[share.capability] as 'info' },
      { key: 'granted_at', label: say('since'), kind: 'day' },
      { key: 'granted_by', label: say('by'), value: share => this.records.record(PERSON, share.granted_by), wideOnly: true },
    ];
  });

  private whoIs(share: Share): string {
    return this.records.record(share.principal_type === 'team' ? 'team' : PERSON, share.principal_id) || this.lang.translate('names.unnamed');
  }
  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected ended(how: 'shared' | 'handed'): void {
    this.sharing.set(false);
    this.handing.set(false);
    this.work.clear();
    this.work.done.set(this.lang.translate(`recordShares.${how}`));
    this.reload();
  }

  protected async take(share: Share): Promise<void> {
    const name = this.whoIs(share);
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('recordShares.takeTitle'),
      message: this.lang.translate(share.capability === 'deny' ? 'recordShares.takeDenyAsk' : 'recordShares.takeAsk', { name }),
      confirmText: this.lang.translate('recordShares.take'), cancelText: this.lang.translate('work.keep'), variant: 'danger',
    });
    if (sure) await this.work.run(this.record() ? this.service.deleteRecordShare(share.id) : this.service.deleteEntityDefaultShare(share.id), this.lang.translate('recordShares.taken', { name }));
  }
}
