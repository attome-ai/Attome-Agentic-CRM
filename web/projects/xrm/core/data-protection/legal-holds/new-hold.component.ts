import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import { PeoplePickerComponent, RecordPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom } from 'rxjs';

import { HoldWords } from './hold-words';
import { LegalHoldsService, type PlacedHold } from './legal-holds.service';

const COVERS = ['one', 'every'] as const;

/** Places a legal hold on a record or a whole record type, and tells the people who must keep it. */
@Component({
  selector: 'xrm-new-hold',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, PeoplePickerComponent, RecordPickerComponent, TranslatePipe, TypePickerComponent],
  template: `
    <base-modal side testId="new-hold" [open]="true" [heading]="'legalHolds.add' | translate" [lead]="'legalHolds.addLead' | translate" (closed)="closed.emit()">
      <form id="new-hold" class="field-stack" (submit)="$event.preventDefault(); save()">
        <label class="field"><span>{{ 'legalHolds.matter' | translate }}</span>
          <input required maxlength="200" dir="auto" autocomplete="off" list="hold-matters" data-matter-name [value]="matter()" (input)="matter.set($any($event.target).value); failed.set(null)" />
          <span class="hint">{{ 'legalHolds.matterHint' | translate }}</span></label>
        <datalist id="hold-matters">@for (one of matters(); track one) { <option [value]="one"></option> }</datalist>
        <div class="field"><label for="hold-type">{{ 'legalHolds.type' | translate }}</label>
          <xrm-type-picker required inputId="hold-type" testId="hold-type" [value]="entity()" (valueChange)="entity.set($event); record.set(null)" /></div>
        <fieldset class="choice-cards">
          <legend>{{ 'legalHolds.held' | translate }}</legend>
          @for (one of covers; track one) {
            <label><input type="radio" name="hold-covers" [value]="one" [checked]="covering() === one" (change)="covering.set(one)" /><strong>{{ words.say('cover.' + one) }}</strong><span class="hint">{{ words.say('coverText.' + one) }}</span></label>
          }
        </fieldset>
        @if (covering() === 'one') {
          <div class="field"><label for="hold-record">{{ 'legalHolds.record' | translate }}</label>
            <xrm-record-picker required inputId="hold-record" testId="hold-record" [entity]="entity() ?? ''" [disabled]="!entity()" [(value)]="record" /></div>
        }
        <div class="field"><label for="hold-people">{{ 'legalHolds.tell' | translate }}</label>
          <xrm-people-picker inputId="hold-people" testId="hold-people" [(ids)]="people" />
          <span class="hint">{{ 'legalHolds.tellHint' | translate }}</span></div>
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="new-hold" class="btn btn-primary" data-save [disabled]="busy() || !ready()">{{ 'legalHolds.place' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class NewHoldComponent {
  private readonly service = inject(LegalHoldsService);
  protected readonly words = inject(HoldWords);

  /** The record type the page is narrowed to. */
  readonly type = input<string | null>(null);
  readonly saved = output<PlacedHold>();
  readonly closed = output();

  protected readonly covers = COVERS;
  protected readonly matter = signal('');
  protected readonly entity = linkedSignal<string | null>(() => this.type());
  protected readonly covering = signal<(typeof COVERS)[number]>('one');
  protected readonly record = signal<string | null>(null);
  protected readonly people = signal<readonly string[]>([]);
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);
  protected readonly ready = computed(() => !!this.matter().trim() && !!this.entity() && (this.covering() === 'every' || !!this.record()));

  /** The matters that hold something already, to be named the same way again. */
  private readonly inForce = answerTo(() => 1, () => this.service.list({ status: 'active', entity_logicalname: null, matter: null }, 1, 200));
  protected readonly matters = computed(() => [...new Set(this.inForce.value()?.items.map(hold => hold.matter_reference))]);

  protected async save(): Promise<void> {
    const entity = this.entity();
    if (this.busy() || !this.ready() || !entity) return;
    this.busy.set(true);
    try {
      this.saved.emit(await firstValueFrom(this.service.place({
        entity_logicalname: entity, record_id: this.covering() === 'one' ? this.record() : null, matter_reference: this.matter().trim(), user_ids: this.people(),
      })));
    } catch (error) {
      this.failed.set(this.words.fault(error));
    } finally {
      this.busy.set(false);
    }
  }
}
