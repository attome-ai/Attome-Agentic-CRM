import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { LocalFormat, TranslatePipe, addDays } from '@attome/base';
import { StepUpService } from '@attome/base/step-up';
import { MessageComponent, ModalComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, PERSON, RecordNames } from '@attome/xrm/core/shipped-names';
import { firstValueFrom } from 'rxjs';

import { CatalogWords } from './catalog-words';
import { type CatalogRequest, type CatalogRequestItem, DataCatalogService } from './data-catalog.service';

/** Says yes to a request for access: with which role, and until when. */
@Component({
  selector: 'xrm-give-access',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ModalComponent, TranslatePipe],
  template: `
    <base-modal side testId="give-access" [open]="true" [heading]="words.say('giveTo', { name: who() })" [lead]="words.say('theirReason', { reason: request().reason })" (closed)="closed.emit()">
      @if (roles.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
      @else if (!roles.value()) { <base-message kind="loading" [rows]="3" /> }
      @else if (!roles.value()!.items.length) { <base-message kind="empty" icon="las la-key" [heading]="'dataCatalog.noRole' | translate" [text]="'dataCatalog.noRoleText' | translate" /> }
      @else {
        <form id="give-access" class="field-stack" (submit)="$event.preventDefault(); give()">
          <fieldset class="choice-cards"><legend>{{ 'dataCatalog.withRole' | translate: { what: words.name(request().asset) } }}</legend>
            @for (one of roles.value()!.items; track one.id) {
              <label [attr.data-role]="one.id"><input type="radio" name="give-role" required [value]="one.id" [checked]="role() === one.id" (change)="role.set(one.id)" />
                <strong dir="auto">{{ types.shipped(one.name) }}</strong>
                <span class="hint">@if (one.description) { <span dir="auto">{{ types.shipped(one.description) }}</span>&ngsp; }{{ words.count('rights', one.privileges) }}</span></label>
            }
          </fieldset>
          <label class="field"><span>{{ 'dataCatalog.until' | translate }}</span>
            <input type="date" data-until [min]="tomorrow" [value]="until()" (change)="until.set($any($event.target).value)" />
            <span class="hint">{{ 'dataCatalog.untilHint' | translate }}</span></label>
          @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        </form>
      }
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="give-access" class="btn btn-primary" data-give-now [disabled]="busy() || !role()">{{ 'dataCatalog.giveNow' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class GiveAccessComponent {
  private readonly service = inject(DataCatalogService);
  private readonly stepUp = inject(StepUpService);
  private readonly names = inject(RecordNames);
  private readonly format = inject(LocalFormat);
  protected readonly types = inject(EntityNames);
  protected readonly words = inject(CatalogWords);

  readonly request = input.required<CatalogRequestItem>();
  readonly given = output<CatalogRequest>();
  readonly closed = output();

  protected readonly turn = signal(0);
  protected readonly roles = answerTo(() => ({ id: this.request().id, turn: this.turn() }), ({ id }) => this.service.roles(id));
  protected readonly who = computed(() => this.names.record(PERSON, this.request().requester_id) || this.words.say('somebody'));
  protected readonly role = signal('');
  protected readonly until = signal('');
  protected readonly tomorrow = addDays(this.format.today(), 1);
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected async give(): Promise<void> {
    const [role_id, until] = [this.role(), this.until()];
    if (this.busy() || !role_id) return;
    this.busy.set(true);
    this.failed.set(null);
    try {
      // It holds through the day that was chosen.
      const valid_until = until ? this.format.fromInput(`${addDays(until, 1)}T00:00`) : null;
      this.given.emit(await firstValueFrom(this.stepUp.run('role_change', () => this.service.decide(this.request().id, { grant: true, role_id, valid_until }))));
    } catch (error) {
      this.failed.set(this.words.fault(error, 'answeredAlready'));
    } finally {
      this.busy.set(false);
    }
  }
}
