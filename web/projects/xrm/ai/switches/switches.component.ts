import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { AuthService, SdkService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

import { AiPlacesComponent } from './places.component';
import { SwitchOffComponent, type SwitchedOff } from './switch-off.component';
import { type ScopeSwitch, SwitchWords } from './switch-words';

const SWITCHES = '/api/v1/admin/ai/switches';

/** Stopping AI at once: where it works, and the single agent or action that misbehaves. */
@Component({
  selector: 'xrm-ai-switches',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AiPlacesComponent, DataTableComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, SwitchOffComponent, TranslatePipe],
  providers: [SwitchWords],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'aiSwitches.title' | translate" [lead]="'aiSwitches.lead' | translate" />
      <xrm-ai-places />
      <div class="section-header">
        <div><h2>{{ 'aiSwitches.single' | translate }}</h2><p class="muted">{{ 'aiSwitches.singleLead' | translate }}</p></div>
        @if (rows()?.length) { <button type="button" class="btn" data-new (click)="adding.set(true)">{{ 'aiSwitches.new' | translate }}</button> }
      </div>
      <base-outcome [work]="work" />
      <base-data-table testId="switches" rowKey="scope_key" [columns]="columns()" [rows]="rows()" [error]="found.error()" (retry)="reload()" [label]="'aiSwitches.single' | translate"
                       [emptyHeading]="'aiSwitches.none' | translate" [emptyText]="'aiSwitches.noneText' | translate">
        <ng-template [baseRowActions]="rows()" let-row>
          @if (!row.enabled) {
            @if (row.changed_by && row.changed_by === me()) { <span class="cell-muted" data-other>{{ 'aiSwitches.another' | translate }}</span> }
            @else { <button type="button" class="btn btn-sm" data-on [disabled]="work.busy()" (click)="turnOn(row)">{{ 'aiSwitches.turnOn' | translate }}</button> }
          }
        </ng-template>
        <button emptyAction type="button" class="btn" data-new (click)="adding.set(true)">{{ 'aiSwitches.new' | translate }}</button>
      </base-data-table>
    </section>
    @if (adding()) { <xrm-ai-switch-off [busy]="work.busy()" (confirmed)="turnOff($event)" (closed)="adding.set(false)" /> }
  `,
  styles: '.section-header { margin: 0; }',
})
export class AiSwitchesComponent {
  private readonly sdk = inject(SdkService);
  private readonly dialogs = inject(DialogService);
  private readonly names = inject(RecordNames);
  protected readonly words = inject(SwitchWords);
  protected readonly me = inject(AuthService).userId;

  private readonly turn = signal(1);
  protected readonly found = answerTo(() => this.turn(), () => this.sdk.getAllPages<ScopeSwitch>(SWITCHES));
  protected readonly rows = this.found.value;
  protected readonly work = pageWork(() => this.reload());
  protected readonly adding = signal(false);
  protected readonly columns = computed<DataColumn<ScopeSwitch>[]>(() => {
    const say = (key: string) => this.words.say(key);
    return [
      { key: 'what', label: say('what'), value: row => this.words.what(row), note: row => this.words.kind(row.scope_kind) },
      { key: 'enabled', label: say('state'), kind: 'status', value: row => say(row.enabled ? 'on' : 'off'), tone: row => (row.enabled ? 'good' : 'danger') },
      { key: 'why', label: say('why'), value: row => this.words.why(row) },
      { key: 'changed_by', label: say('by'), value: row => (row.changed_by ? this.names.record(PERSON, row.changed_by) : say('itself')) },
      { key: 'changed_at', label: say('when'), kind: 'moment' },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected async turnOff({ kind, key, reason }: SwitchedOff): Promise<void> {
    const what = this.words.what({ scope_kind: kind, scope_key: key });
    await this.send(kind, key, { enabled: false, reason }, this.words.say('offNow', { what }));
    this.adding.set(false);
  }

  protected async turnOn(row: ScopeSwitch): Promise<void> {
    const what = this.words.what(row);
    if (!await this.dialogs.confirm({ title: this.words.say('askOn', { what }), message: this.words.say('askOnText'), confirmText: this.words.say('turnOn') })) return;
    await this.send(row.scope_kind, row.scope_key, { enabled: true, reason: null }, this.words.say('onNow', { what }));
  }

  private send(kind: string, key: string, body: { enabled: boolean; reason: string | null }, said: string) {
    return this.work.run(this.sdk.put(`${SWITCHES}/${encodeURIComponent(kind)}/${encodeURIComponent(key)}`, { body }), said, this.words.say('otherPerson'));
  }
}
