import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, ModalComponent } from '@attome/base/ui';
import { PeoplePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { firstValueFrom } from 'rxjs';

import { HoldWords } from './hold-words';
import { type HoldPerson, type LegalHold, LegalHoldsService } from './legal-holds.service';

/** Who was asked to keep what a hold covers, who confirmed it, and whom else to ask. */
@Component({
  selector: 'xrm-hold-people',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, ModalComponent, PeoplePickerComponent, RecordNameComponent, TranslatePipe],
  template: `
    <base-modal side testId="hold-people" [open]="true" [heading]="hold().matter_reference" [lead]="'legalHolds.peopleLead' | translate" (closed)="closed.emit()">
      <div class="page-stack">
        @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
        <base-data-table testId="hold-people-list" rowKey="user_id" [columns]="columns()" [rows]="people()" [error]="found.error()" (retry)="turn.set(turn() + 1)"
                         [label]="'legalHolds.people' | translate" [emptyHeading]="'legalHolds.nobody' | translate" [emptyText]="hold().released_at ? '' : ('legalHolds.nobodyText' | translate)">
          <ng-template [baseCell]="found.value()" column="user_id" let-row><xrm-record-name [id]="row.user_id" avatar /></ng-template>
        </base-data-table>
        @if (!hold().released_at) {
          <form id="tell-people" class="field-stack" (submit)="$event.preventDefault(); tell()">
            <div class="field"><label for="more-people">{{ 'legalHolds.tellMore' | translate }}</label>
              <xrm-people-picker required inputId="more-people" testId="more-people" [(ids)]="more" />
              <span class="hint">{{ 'legalHolds.tellHint' | translate }}</span></div>
            @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
          </form>
        }
      </div>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'ui.close' | translate }}</button>
        @if (!hold().released_at) { <button type="submit" form="tell-people" class="btn btn-primary" data-tell [disabled]="busy() || !more().length">{{ 'legalHolds.tellThem' | translate }}</button> }
      </ng-container>
    </base-modal>
  `,
})
export class HoldPeopleComponent {
  private readonly service = inject(LegalHoldsService);
  protected readonly words = inject(HoldWords);

  readonly hold = input.required<LegalHold>();
  /** Somebody else was told. */
  readonly told = output();
  readonly closed = output();

  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ id: this.hold().id, turn: this.turn() }), ({ id }) => this.service.people(id));
  /** In the order they were told, and whoever has not confirmed it yet first. */
  protected readonly people = computed(() => {
    const people = this.found.value();
    return people && [...people].sort((a, b) => Number(!!a.acknowledged_at) - Number(!!b.acknowledged_at));
  });
  protected readonly columns = computed<DataColumn<HoldPerson>[]>(() => [
    { key: 'user_id', label: this.words.say('person'), value: row => this.words.person(row.user_id) },
    { key: 'notified_at', label: this.words.say('toldOn'), kind: 'day' },
    { key: 'acknowledged_at', label: this.words.say('confirmedOn'), kind: 'day' },
  ]);

  protected readonly more = signal<readonly string[]>([]);
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected async tell(): Promise<void> {
    if (this.busy() || !this.more().length) return;
    this.busy.set(true);
    this.failed.set(null);
    try {
      const { length } = await firstValueFrom(this.service.tell(this.hold().id, this.more()));
      this.done.set(length ? this.words.count('toldNow', length) : this.words.say('toldBefore'));
      this.more.set([]);
      this.turn.update(turn => turn + 1);
      this.told.emit();
    } catch (error) {
      this.done.set(null);
      this.failed.set(this.words.fault(error));
    } finally {
      this.busy.set(false);
    }
  }
}
