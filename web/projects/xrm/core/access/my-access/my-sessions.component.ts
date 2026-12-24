import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LangService, SdkService, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, OutcomeComponent, RowActionsDirective, StatusComponent, pageWork } from '@attome/base/ui';
import { SessionWords } from '@attome/xrm/core/access/data';
import { answerTo } from '@attome/xrm/core/query/data';

/** One place the person is signed in at. */
export interface MySession {
  id: string;
  device_label: string | null;
  user_agent: string | null;
  sign_in_method: string | null;
  client_kind: string;
  created_at: string;
  last_activity_at: string | null;
  is_current: boolean;
}

const SESSIONS = '/api/v1/auth/sessions';

/** Where the person is signed in, and signing out there. Leaving this device itself is the menu's "Sign out". */
@Component({
  selector: 'xrm-my-sessions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, OutcomeComponent, RowActionsDirective, StatusComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <div class="section-header">
      <div><h2>{{ 'mySessions.title' | translate }}</h2><p class="muted">{{ 'mySessions.lead' | translate }}</p></div>
      @if (elsewhere()) { <button type="button" class="btn" data-everywhere [disabled]="work.busy()" (click)="leaveOthers()">{{ 'mySessions.endOthers' | translate }}</button> }
    </div>
    <base-outcome [work]="work" />
    <base-data-table testId="my-sessions" [columns]="columns()" [rows]="rows()" [error]="found.error()" (retry)="reload()" [label]="'mySessions.title' | translate" [emptyHeading]="'mySessions.none' | translate">
      <ng-template [baseCell]="rows()" column="device" let-row>
        {{ words.device(row.device_label) }} @if (row.is_current) { <base-status tone="good" [label]="'mySessions.thisDevice' | translate" /> }
      </ng-template>
      <ng-template [baseRowActions]="rows()" let-row>
        @if (!row.is_current) { <button type="button" class="btn-text" [attr.data-end]="row.id" [disabled]="work.busy()" (click)="leave(row)">{{ 'mySessions.end' | translate }}</button> }
      </ng-template>
    </base-data-table>
  `,
  styles: `.section-header { margin: 0; }`,
})
export class MySessionsComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  protected readonly words = inject(SessionWords);

  private readonly turn = signal(1);
  protected readonly found = answerTo(() => this.turn(), () => this.sdk.getAllPages<MySession>(SESSIONS));
  /** This device first. */
  protected readonly rows = computed(() => { const all = this.found.value(); return all && [...all].sort((a, b) => Number(b.is_current) - Number(a.is_current)); });
  protected readonly elsewhere = computed(() => !!this.rows()?.some(row => !row.is_current));
  protected readonly work = pageWork(() => this.reload());

  protected readonly columns = computed<DataColumn<MySession>[]>(() => {
    const say = (key: string) => this.lang.translate(`mySessions.${key}`);
    return [
      { key: 'device', label: say('device'), value: row => this.words.device(row.device_label) },
      { key: 'method', label: say('with'), value: row => this.words.method(row.sign_in_method) },
      { key: 'created_at', label: say('since'), kind: 'moment' },
      { key: 'last_activity_at', label: say('lastActive'), kind: 'ago' },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected async leave(row: MySession): Promise<void> {
    await this.work.run(this.sdk.delete(`${SESSIONS}/${encodeURIComponent(row.id)}`), this.lang.translate('mySessions.ended', { device: this.words.device(row.device_label) }));
  }

  protected async leaveOthers(): Promise<void> {
    await this.work.run(this.sdk.post(`${SESSIONS}/end-others`, { body: {} }), this.lang.translate('mySessions.endedOthers'));
  }
}
