import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { AuthService, LocalFormat, TranslatePipe, addDays } from '@attome/base';
import { type DataColumn, DataTableComponent, ModalComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom } from 'rxjs';

import { DomainWords } from './domain-words';
import { type DataDomain, type DomainPolicy, DomainsService, type PolicyException } from './domains.service';
import { PolicyTargetComponent } from './policy-target.component';

/** Where a policy does not hold: who asked for it, why, until when and what was decided. */
@Component({
  selector: 'xrm-policy-exceptions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, ModalComponent, PolicyTargetComponent, TranslatePipe],
  template: `
    <base-modal side wide testId="policy-exceptions" [open]="true" [heading]="words.say('exceptionsOf', { name: words.policy(policy()) })" (closed)="closed.emit()">
      @if (asking()) {
        <form id="exception-form" class="field-stack" (submit)="$event.preventDefault(); ask()">
          <xrm-policy-target fields inputId="exception" [target]="target()" (targetChange)="target.set($event); failed.set(null)" />
          <label class="field"><span>{{ 'governanceDomains.why' | translate }}</span>
            <textarea required rows="3" maxlength="2000" data-exception-reason [value]="reason()" (input)="reason.set($any($event.target).value); failed.set(null)"></textarea></label>
          <label class="field"><span>{{ 'governanceDomains.until' | translate }}</span>
            <input type="date" data-exception-until [min]="tomorrow" [value]="until()" (change)="until.set($any($event.target).value)" />
            <span class="hint">{{ 'governanceDomains.untilHint' | translate }}</span></label>
          <p class="hint">{{ 'governanceDomains.exceptionHint' | translate }}</p>
          @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        </form>
      } @else {
        @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
        @if (!canDecide()) { <p class="notice" data-nobody-decides><i class="las la-info-circle" aria-hidden="true"></i>{{ 'governanceDomains.exceptionNobody' | translate }}</p> }
        <base-data-table testId="exceptions" [columns]="columns()" [rows]="exceptions.value()" [error]="exceptions.error()" (retry)="reload()"
                         [label]="'governanceDomains.exceptions' | translate" [emptyHeading]="'governanceDomains.noExceptions' | translate" [emptyText]="'governanceDomains.noExceptionsText' | translate" />
      }
      <ng-container modalActions>
        @if (asking()) {
          <button type="button" class="btn" (click)="asking.set(false)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="exception-form" class="btn btn-primary" data-exception-send [disabled]="busy()">{{ 'governanceDomains.askException' | translate }}</button>
        } @else {
          <button type="button" class="btn" (click)="closed.emit()">{{ 'ui.close' | translate }}</button>
          <button type="button" class="btn btn-primary" data-exception-ask [disabled]="!canDecide()" (click)="begin()">{{ 'governanceDomains.askException' | translate }}</button>
        }
      </ng-container>
    </base-modal>
  `,
})
export class PolicyExceptionsComponent {
  private readonly service = inject(DomainsService);
  private readonly auth = inject(AuthService);
  private readonly format = inject(LocalFormat);
  protected readonly words = inject(DomainWords);

  readonly domain = input.required<DataDomain>();
  readonly policy = input.required<DomainPolicy>();
  readonly closed = output();
  /** One more was asked for. */
  readonly changed = output();

  private readonly turn = signal(0);
  protected readonly exceptions = answerTo(() => `${this.policy().id} ${this.turn()}`, () => this.service.exceptions(this.policy().id));
  protected readonly asking = signal(false);
  protected readonly target = signal('');
  protected readonly reason = signal('');
  protected readonly until = signal('');
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);
  protected readonly tomorrow = addDays(this.format.today(), 1);

  /** Whoever asks never decides: another owner or steward has to be there. */
  protected readonly canDecide = computed(() => [...this.domain().owners, ...this.domain().stewards].some(id => id !== this.auth.userId()));

  protected readonly columns = computed<DataColumn<PolicyException>[]>(() => [
    { key: 'target_ref', label: this.words.say('covers'), value: row => this.words.target(row.target_ref), note: row => row.reason },
    { key: 'status', label: this.words.say('state'), kind: 'status' },
    { key: 'expires_at', label: this.words.say('until'), kind: 'day', written: row => this.format.day(row.expires_at) },
    { key: 'requested_by', label: this.words.say('askedBy'), value: row => (row.requested_by ? this.words.person(row.requested_by) : null) },
  ]);

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected begin(): void {
    this.target.set('');
    this.reason.set('');
    this.until.set('');
    this.done.set(null);
    this.failed.set(null);
    this.asking.set(true);
  }

  protected async ask(): Promise<void> {
    const [target_ref, reason, until] = [this.target(), this.reason().trim(), this.until()];
    if (this.busy() || !target_ref || !reason) return;
    this.busy.set(true);
    try {
      // It holds through the day that was chosen.
      const expires_at = until ? this.format.fromInput(`${addDays(until, 1)}T00:00`) : null;
      await firstValueFrom(this.service.askException(this.policy().id, { target_ref, reason, expires_at }));
      this.asking.set(false);
      this.done.set(this.words.say('exceptionSent'));
      this.reload();
      this.changed.emit();
    } catch (error) {
      this.failed.set(this.words.fault(error, 'notNow'));
    } finally {
      this.busy.set(false);
    }
  }
}
