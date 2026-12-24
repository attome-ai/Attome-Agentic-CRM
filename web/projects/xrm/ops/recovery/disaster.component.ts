import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { type ApiError, LangService, MomentPipe, SdkService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { StatusComponent, type Tone } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { type Observable, map } from 'rxjs';

/** `attome_ops::disasters::Disaster`. */
export interface Disaster {
  id: string;
  declared_by: string;
  declared_at: string;
  scenario: string;
  summary: string;
  closed_at: string | null;
  row_version: number;
}

/** `attome_ops::disasters::DisasterApproval`. */
export interface DisasterAction {
  approval_id: string;
  status: string;
  action: string | null;
  disaster_id: string | null;
}

export const ACTIONS = ['switch_site', 'replace_live_data', 'failback'] as const;

const TONES: Record<string, Tone> = { pending: 'info', approved: 'info', executing: 'info', executed: 'good', rejected: 'danger' };

/**
 * AB3-T10: one declared disaster: what happened, what was asked for and how
 * far each step is. A step only starts once a second person approved it.
 */
@Component({
  selector: 'attome-ops-disaster',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MomentPipe, RecordNameComponent, StatusComponent, TranslatePipe],
  host: { class: 'card' },
  template: `
    @let one = disaster();
    <div class="section-header">
      <h3>{{ 'ops.recovery.scenarios.' + one.scenario | translate }}</h3>
      <base-status [label]="(one.closed_at ? 'ops.recovery.closed' : 'ops.recovery.open') | translate" [tone]="one.closed_at ? 'neutral' : 'danger'" />
    </div>
    <p dir="auto">{{ one.summary }}</p>
    <p class="row-note">{{ one.declared_at | moment }} · <xrm-record-name [entity]="person" [id]="one.declared_by" /></p>
    @if (steps.value()?.length) {
      <ul class="row-list" data-testid="rc-steps">
        @for (step of steps.value(); track step.approval_id) {
          <li><span class="row-text">{{ 'ops.recovery.actions.' + (step.action ?? 'unknown') | translate }}</span>
            <base-status [label]="'ops.recovery.approval.' + step.status | translate" [tone]="tones[step.status] ?? 'neutral'" /></li>
        }
      </ul>
    }
    @if (failed() || steps.error(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (mayAct() && !one.closed_at) {
      <div class="btn-row-inline">
        @for (action of actions; track action) {
          <button type="button" class="btn btn-sm" [attr.data-step]="action" [disabled]="busy()" (click)="ask(action)">{{ 'ops.recovery.actions.' + action | translate }}</button>
        }
        <button type="button" class="btn btn-sm" data-testid="rc-close" [disabled]="busy()" (click)="close()">{{ 'ops.recovery.close' | translate }}</button>
      </div>
    }
  `,
  styles: ':host { display: grid; gap: .75rem; } p { margin: 0; }',
})
export class DisasterComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly dialog = inject(DialogService);

  readonly disaster = input.required<Disaster>();
  readonly mayAct = input.required<boolean>();
  /** It was closed. */
  readonly changed = output<void>();

  protected readonly person = PERSON;
  protected readonly actions = ACTIONS;
  protected readonly tones = TONES;
  private readonly turn = signal(0);
  protected readonly steps = answerTo(() => ({ path: this.path(), turn: this.turn() }), ({ path }) =>
    this.sdk.get<{ items: DisasterAction[] }>(`${path}/actions`).pipe(map(page => page.items)));
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected async ask(action: string): Promise<void> {
    const name = this.lang.translate(`ops.recovery.actions.${action}`);
    const sure = await this.dialog.confirm({ title: name, message: this.lang.translate('ops.recovery.needsSecond'), confirmText: this.lang.translate('ops.recovery.askApproval') });
    if (sure) this.run(this.sdk.post(`${this.path()}/actions`, { body: { action } }), () => this.turn.update(turn => turn + 1));
  }

  protected async close(): Promise<void> {
    const sure = await this.dialog.confirm({
      title: this.lang.translate('ops.recovery.closeTitle'), message: this.lang.translate('ops.recovery.closeText'), confirmText: this.lang.translate('ops.recovery.close'),
    });
    if (sure) this.run(this.sdk.post(`${this.path()}/close`, { body: {} }, { ifMatch: this.disaster().row_version }), () => this.changed.emit());
  }

  private path(): string {
    return `/api/v1/ops/disasters/${encodeURIComponent(this.disaster().id)}`;
  }

  private run(call: Observable<unknown>, then: () => void): void {
    this.busy.set(true);
    this.failed.set(null);
    call.subscribe({
      next: () => {
        this.busy.set(false);
        then();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.failed.set(this.lang.errorText(e));
      },
    });
  }
}
