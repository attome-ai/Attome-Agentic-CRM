import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { type ApiError, LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, RowActionsDirective, type Tone } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom } from 'rxjs';

import { MasterDataService, type SystemVersion } from './master-data.service';

const TONES: Readonly<Record<string, Tone>> = { attached: 'good', held: 'warning', detached: 'neutral' };

/** What each system sent of one record; a version may be left out of it. The values it sent are never shown: some may not be for the reader. */
@Component({
  selector: 'xrm-system-versions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, RowActionsDirective, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    <base-data-table rowKey="contribution_id" testId="system-versions" [columns]="columns()" [rows]="versions.value()?.items" [error]="versions.error()"
                     [label]="'masterData.versions' | translate" [emptyHeading]="'masterData.versionsNone' | translate" (retry)="reload()">
      <ng-template [baseRowActions]="versions.value()?.items" let-row>
        @if (mayAct() && row.status === 'attached') {
          <button type="button" class="btn btn-sm" data-leave-out [disabled]="busy()" [attr.aria-label]="'masterData.leaveOutOf' | translate: { system: row.source_system }" (click)="leaveOut(row)">{{ 'masterData.leaveOut' | translate }}</button>
        }
      </ng-template>
    </base-data-table>
  `,
})
export class SystemVersionsComponent {
  private readonly lang = inject(LangService);
  private readonly dialogs = inject(DialogService);
  private readonly master = inject(MasterDataService);

  readonly entityName = input.required<string>();
  readonly recordId = input.required<string>();
  readonly mayAct = input(false);
  readonly changed = output();

  private readonly turn = signal(0);
  protected readonly versions = answerTo(() => ({ entity: this.entityName(), id: this.recordId(), turn: this.turn() }), one => this.master.versions(one.entity, one.id));
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);
  protected readonly columns = computed<DataColumn<SystemVersion>[]>(() => {
    const say = (key: string) => this.lang.translate(`masterData.${key}`);
    return [
      { key: 'source_system', label: say('system') },
      { key: 'external_id', label: say('number'), kind: 'code' },
      { key: 'received_at', label: say('arrived'), kind: 'moment' },
      { key: 'status', label: say('state'), kind: 'status', value: row => say(`status.${row.status}`), tone: row => TONES[row.status] },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected async leaveOut(version: SystemVersion): Promise<void> {
    const system = version.source_system;
    if (this.busy() || !await this.dialogs.confirm({
      title: this.lang.translate('masterData.leaveOutAsk', { system }), message: this.lang.translate('masterData.leaveOutText', { system }), confirmText: this.lang.translate('masterData.leaveOut'),
    })) return;
    this.busy.set(true);
    this.done.set(null);
    this.failed.set(null);
    try {
      await firstValueFrom(this.master.detach(this.entityName(), version.contribution_id), { defaultValue: null });
      this.done.set(this.lang.translate('masterData.leftOut', { system }));
      this.reload();
      this.changed.emit();
    } catch (error) {
      this.failed.set(this.lang.errorText(error as ApiError));
    } finally {
      this.busy.set(false);
    }
  }
}
