import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { type ApiError, LangService, LocalFormat, TranslatePipe, countryChoices } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, MessageComponent } from '@attome/base/ui';
import { EntityService } from '@attome/xrm/core/entity/data';
import { ConditionsComponent } from '@attome/xrm/core/entity/list';
import { FieldPickerComponent } from '@attome/xrm/core/entity/pickers';
import { BulkJobRunner, type ListCondition, conditionFields, filtersOf, isBulkTerminal } from '@attome/xrm/core/entity/shared';
import { type QueryFilter, answerTo } from '@attome/xrm/core/query/data';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { firstValueFrom } from 'rxjs';

import { type CleanUp, type CleanUpDone, type CleanUpPreview, DataQualityService, FIXES, type Fix, MOST_RECORDS, PHONE_COUNTRIES } from './data-quality.service';
import { QualityWords } from './quality-words';

/** The same value before and after, written small under each way to clean up. */
const EXAMPLES: Readonly<Record<Fix, readonly [string, string]>> = {
  trim_spaces: ['Acme   Trading ', 'Acme Trading'], title_case: ['acme trading', 'Acme Trading'], digits_to_western: ['٠٥٠١٢٣٤٥٦٧', '0501234567'], phone_e164: ['050 123 4567', '+966501234567'],
};
type Sample = CleanUpPreview['samples'][number];

/**
 * Tidies up one text field on many records at once: what to clean up, on
 * which records, a look at what would change, and a way back afterwards.
 */
@Component({
  selector: 'xrm-quality-cleanup',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, ConditionsComponent, DataTableComponent, FieldPickerComponent, MessageComponent, RecordNameComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (!type()) {
      <div class="card"><base-message kind="empty" icon="las la-broom" [heading]="'dataQuality.cleanTypeFirst' | translate" [text]="'dataQuality.cleanTypeFirstText' | translate" /></div>
    } @else {
      <form class="card field-stack" (submit)="$event.preventDefault(); look()">
        <div class="form-row-2">
          <div class="field"><label for="clean-field">{{ 'dataQuality.field' | translate }}</label>
            <xrm-field-picker required inputId="clean-field" testId="clean-field" [entity]="type()" [types]="textOnly" [(value)]="field" /></div>
          @if (fix() === 'phone_e164') {
            <label class="field"><span>{{ 'dataQuality.country' | translate }}</span>
              <select data-country (change)="country.set($any($event.target).value)">
                <option value="" [selected]="!country()">{{ 'dataQuality.ownCountry' | translate }}</option>
                @for (one of countries(); track one.value) { <option [value]="one.value" [selected]="one.value === country()">{{ one.label }}</option> }
              </select>
              <span class="hint">{{ 'dataQuality.countryHint' | translate }}</span></label>
          }
        </div>
        <fieldset class="choice-cards"><legend>{{ 'dataQuality.whatToFix' | translate }}</legend>
          @for (one of fixes; track one) {
            <label><input type="radio" name="clean-fix" [value]="one" [checked]="fix() === one" (change)="fix.set(one)" /><strong>{{ 'dataQuality.fix.' + one | translate }}</strong>
              <span class="hint" dir="ltr"><span class="before">{{ examples[one][0] }}</span> → {{ examples[one][1] }}</span></label>
          }
        </fieldset>
        <fieldset class="bare"><legend>{{ 'dataQuality.whichRecords' | translate }}</legend>
          <p class="hint">{{ 'dataQuality.whichRecordsHint' | translate: { most: format.number(most) } }}</p>
          <xrm-conditions [fields]="offered()" [known]="schema.value()?.fields ?? []" [(conditions)]="conditions" /></fieldset>
        <div class="btn-row-inline"><button type="submit" class="btn" [class.btn-primary]="!preview()" data-clean-look [disabled]="busy()">{{ 'dataQuality.look' | translate }}</button></div>
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      @if (preview(); as found) {
        <div class="section-header"><h2 data-clean-counts>{{ counts(found) }}</h2>
          @if (found.to_change) { <button type="button" class="btn btn-primary" data-clean-apply [disabled]="busy()" (click)="apply()">{{ words.count('cleanNow', found.to_change) }}</button> }</div>
        @if (found.to_change) {
          <base-data-table testId="clean-samples" [searchable]="false" [columns]="columns()" [rows]="found.samples" [label]="'dataQuality.samples' | translate">
            <ng-template [baseCell]="found.samples" column="id" let-row><xrm-record-name [entity]="type()" [id]="row.id" link /></ng-template>
            <ng-template [baseCell]="found.samples" column="before" let-row><span class="before" dir="auto">{{ valueOf(row.before) }}</span></ng-template>
            <ng-template [baseCell]="found.samples" column="after" let-row><span class="before" dir="auto">{{ valueOf(row.after) }}</span></ng-template>
          </base-data-table>
          @if (found.to_change > found.samples.length) { <p class="hint">{{ words.count('samplesOnly', found.samples.length) }}</p> }
        }
      }
      @if (outcome(); as end) {
        <div class="notice" role="status" data-clean-done [attr.data-tone]="end.good ? 'good' : 'info'"><i [class]="end.good ? 'las la-check-circle' : 'las la-info-circle'" aria-hidden="true"></i><p>{{ end.text }}</p>
          @if (!busy() && applied()?.undo?.length) { <button type="button" class="btn btn-sm" data-clean-undo (click)="undo()">{{ 'dataQuality.undo' | translate }}</button> }</div>
      }
    }
  `,
  styles: `
    .before { white-space: pre-wrap; }
  `,
})
export class QualityCleanupComponent {
  private readonly service = inject(DataQualityService);
  private readonly entities = inject(EntityService);
  private readonly jobs = inject(BulkJobRunner);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);
  protected readonly words = inject(QualityWords);

  /** The record type to clean up. */
  readonly type = input.required<string | null>();

  protected readonly fixes = FIXES;
  protected readonly examples = EXAMPLES;
  protected readonly most = MOST_RECORDS;
  protected readonly textOnly = ['text'];
  protected readonly countries = computed(() => countryChoices(this.lang.intlLocale()).filter(one => PHONE_COUNTRIES.includes(one.value)));

  protected readonly schema = answerTo(() => this.type(), type => this.entities.getSchema(type));
  protected readonly offered = computed(() => conditionFields(this.schema.value()?.fields ?? [], null, this.lang.intlLocale()));
  protected readonly field = linkedSignal<string | null, string | null>({ source: this.type, computation: () => null });
  protected readonly fix = signal<Fix>('trim_spaces');
  /** Whose national numbers they are; the company's own without a choice. */
  protected readonly country = signal('');
  protected readonly conditions = linkedSignal<string | null, readonly ListCondition[]>({ source: this.type, computation: () => [] });

  /** What the server is asked for; `null` while no field is chosen. */
  private readonly request = computed<CleanUp | null>(() => {
    const [entity, attribute, fix, country] = [this.type(), this.field(), this.fix(), this.country()];
    if (!entity || !attribute) return null;
    // Only a record that has something in the field can have it tidied up.
    return { entity, attribute, fix: fix === 'phone_e164' && country ? { fix, country } : fix, filters: [{ field: attribute, op: 'is_not_null' }, ...this.chosen()] };
  });

  private readonly looked = signal<{ request: CleanUp; answer: CleanUpPreview } | null>(null);
  /** What would change, as long as nothing else was asked for since. */
  protected readonly preview = computed(() => { const looked = this.looked(); return looked && looked.request === this.request() ? looked.answer : null; });
  protected readonly applied = signal<CleanUpDone | null>(null);
  protected readonly outcome = signal<{ good: boolean; text: string } | null>(null);
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<Sample>[]>(() => [
    { key: 'id', label: this.words.say('record'), sortable: false },
    { key: 'before', label: this.words.say('before'), sortable: false },
    { key: 'after', label: this.words.say('after'), sortable: false },
  ]);

  protected counts(found: CleanUpPreview): string {
    return found.to_change ? this.words.count('toChange', found.to_change) : this.words.say(found.matched ? 'allClean' : 'nobodyThere');
  }

  protected valueOf(values: Readonly<Record<string, unknown>>): string {
    const value = values[this.field() ?? ''];
    return value === null || value === undefined ? '' : String(value);
  }

  protected async look(): Promise<void> {
    const request = this.request();
    if (!request) return;
    await this.work(async () => {
      this.outcome.set(null);
      this.applied.set(null);
      this.looked.set({ request, answer: await firstValueFrom(this.service.tryOut(request)) });
    });
  }

  protected async apply(): Promise<void> {
    const request = this.request();
    if (!request) return;
    await this.work(async () => {
      const applied = await firstValueFrom(this.service.cleanUp(request));
      this.looked.set(null);
      this.applied.set(applied);
      this.outcome.set(await this.result(request.entity, applied, 'cleaned'));
    });
  }

  /** Puts the values back; a record somebody changed since stays as it is. */
  protected async undo(): Promise<void> {
    const [entity, applied] = [this.type(), this.applied()];
    if (!entity || !applied?.undo.length) return;
    await this.work(async () => {
      const reverted = await firstValueFrom(this.entities.bulkEditUndo(entity, applied.undo));
      this.applied.set(null);
      this.outcome.set(await this.result(entity, reverted, 'putBack'));
    });
  }

  /** Follows the change to its end and says what became of it. */
  private async result(entity: string, submitted: { id?: string | null; approval_request_id?: string | null }, done: string): Promise<{ good: boolean; text: string }> {
    if (submitted.approval_request_id) return { good: false, text: this.words.say('awaitsApproval') };
    const id = submitted.id;
    if (!id) return { good: false, text: this.words.say('allClean') };
    this.outcome.set({ good: false, text: this.words.say('working') });
    const status = await firstValueFrom(this.jobs.poll(() => this.entities.bulkStatus(entity, id), now => isBulkTerminal(now.status)));
    if (!isBulkTerminal(status.status)) return { good: false, text: this.words.say('stillRunning') };
    const left = status.total - status.succeeded;
    return { good: !left, text: `${this.words.count(done, status.succeeded)}${left ? ` ${this.words.count('leftAsIs', left)}` : ''}` };
  }

  private chosen(): QueryFilter[] {
    const clock = { today: this.format.today(), startOf: (day: string) => this.format.at(day).toISOString() };
    const fields = this.schema.value()?.fields ?? [];
    return this.conditions().flatMap(one => filtersOf(one, fields.find(field => field.name === one.field), clock));
  }

  private async work(ask: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(null);
    try {
      await ask();
    } catch (error) {
      const tooMany = /^more than \d+ records match/.test((error as ApiError).message);
      this.failed.set(tooMany ? this.words.say('tooMany', { most: this.format.number(MOST_RECORDS) }) : this.words.fault(error));
    } finally {
      this.busy.set(false);
    }
  }
}
