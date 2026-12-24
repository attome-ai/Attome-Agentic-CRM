import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LangService, LocalFormat, SdkService, TranslatePipe, compareText } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { ComboComponent, type ComboOption, type DataColumn, DataTableComponent, ModalComponent, OutcomeComponent, RowActionsDirective, pageWork } from '@attome/base/ui';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { FieldPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, actionWords } from '@attome/xrm/core/shipped-names';

import type { ActionSummary } from '../services/ai-actions.service';

/** A change by an agent that a second person approves (`write_policy::WritePolicy`). */
export interface WriteRule {
  id: string;
  action_id: string;
  /** `null` for every record type. */
  entity: string | null;
  /** With `above`: only when this field is set to more than that. */
  field?: string | null;
  above?: number | null;
  reason: string | null;
  created_at: string;
}

const RULES = '/api/v1/admin/ai/write-policies';

/** Which changes by an agent wait for a second person. */
@Component({
  selector: 'xrm-ai-write-rules',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, DataTableComponent, FieldPickerComponent, ModalComponent, OutcomeComponent, RowActionsDirective, TranslatePipe, TypePickerComponent],
  host: { class: 'page-stack' },
  template: `
    <div class="section-header">
      <p class="muted">{{ 'aiGovernance.rulesLead' | translate }}</p>
      @if (found.value()?.length) { <button type="button" class="btn btn-primary" data-new (click)="start()">{{ 'aiGovernance.add' | translate }}</button> }
    </div>
    @if (!adding()) { <base-outcome [work]="work" /> }
    <base-data-table testId="write-rules" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="reload()" [label]="'aiGovernance.tab.rules' | translate"
                     [emptyHeading]="'aiGovernance.none' | translate" [emptyText]="'aiGovernance.noneText' | translate">
      <ng-template [baseRowActions]="found.value()" let-row><button type="button" class="btn-text" data-remove [disabled]="work.busy()" (click)="remove(row)">{{ 'aiGovernance.remove' | translate }}</button></ng-template>
      <button emptyAction type="button" class="btn btn-primary" data-new (click)="start()">{{ 'aiGovernance.add' | translate }}</button>
    </base-data-table>
    @if (adding()) {
      <base-modal side testId="write-rule" [open]="true" [heading]="'aiGovernance.add' | translate" [lead]="'aiGovernance.rulesLead' | translate" (closed)="adding.set(false)">
        <form id="write-rule-form" class="field-stack" (submit)="$event.preventDefault(); save()">
          <base-outcome [work]="work" />
          <div class="field">
            <label for="rule-action">{{ 'aiGovernance.which' | translate }}</label>
            <base-combo inputId="rule-action" testId="rule-action" required [options]="writes()" [(value)]="action" />
            <p class="hint">{{ 'aiGovernance.whichHint' | translate }}</p>
          </div>
          <div class="field">
            <label for="rule-type">{{ 'aiGovernance.onType' | translate }}</label>
            <xrm-type-picker inputId="rule-type" testId="rule-type" [placeholder]="'aiGovernance.everyType' | translate" [value]="type()" (valueChange)="type.set($event); field.set(null)" />
          </div>
          @if (type(); as one) {
            <div class="form-row-2">
              <div class="field">
                <label for="rule-field">{{ 'aiGovernance.onField' | translate }}</label>
                <xrm-field-picker inputId="rule-field" testId="rule-field" [entity]="one" [types]="amounts" [placeholder]="'aiGovernance.always' | translate" [value]="field()" (valueChange)="field.set($event)" />
              </div>
              @if (field()) { <label class="field"><span>{{ 'aiGovernance.amount' | translate }}</span><input type="number" required step="any" data-above [value]="above()" (input)="above.set($any($event.target).value)" /></label> }
            </div>
          }
          <label class="field"><span>{{ 'aiGovernance.reason' | translate }}</span><textarea rows="2" data-reason [value]="reason()" (input)="reason.set($any($event.target).value)"></textarea></label>
        </form>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="adding.set(false)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="write-rule-form" class="btn btn-primary" data-save [disabled]="work.busy() || !ready()">{{ 'aiGovernance.save' | translate }}</button>
        </ng-container>
      </base-modal>
    }
  `,
  styles: '.section-header { margin: 0; } .section-header > p { max-inline-size: 60ch; }',
})
export class AiWriteRulesComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly types = inject(EntityNames);
  private readonly fields = inject(FieldNames);
  private readonly dialogs = inject(DialogService);

  private readonly turn = signal(1);
  protected readonly found = answerTo(() => this.turn(), () => this.sdk.getAllPages<WriteRule>(RULES));
  protected readonly work = pageWork(() => this.reload());
  protected readonly columns = computed<DataColumn<WriteRule>[]>(() => [
    { key: 'action_id', label: this.say('action'), value: row => actionWords(row.action_id) },
    { key: 'entity', label: this.say('type'), value: row => (row.entity ? this.types.label(row.entity) : this.say('everyType')) },
    { key: 'limit', label: this.say('limit'), value: row => this.limit(row) },
    { key: 'reason', label: this.say('reason') },
    { key: 'created_at', label: this.say('since'), kind: 'day' },
  ]);

  /** The open form, and what stands in it. */
  protected readonly adding = signal(false);
  protected readonly action = signal<string | null>(null);
  protected readonly type = signal<string | null>(null);
  protected readonly field = signal<string | null>(null);
  protected readonly above = signal('');
  protected readonly reason = signal('');
  protected readonly amounts = ['number', 'currency'];
  protected readonly ready = computed(() => !!this.action() && (!this.field() || (this.above() !== '' && Number.isFinite(Number(this.above())))));
  private readonly actions = answerTo(() => this.adding() || null, () => this.sdk.get<{ items: ActionSummary[] }>('/api/v1/actions'));
  protected readonly writes = computed<ComboOption[]>(() => (this.actions.value()?.items ?? []).filter(one => one.risk !== 'Read')
    .map(({ id }) => ({ value: id, label: actionWords(id) })).sort((a, b) => compareText(a.label, b.label)));

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected start(): void {
    this.work.clear();
    for (const one of [this.action, this.type, this.field]) one.set(null);
    this.above.set('');
    this.reason.set('');
    this.adding.set(true);
  }

  protected async save(): Promise<void> {
    if (!this.ready()) return;
    const type = this.type();
    const field = this.field();
    const body = {
      action_id: this.action(), ...(type ? { entity: type } : {}), ...(type && field ? { field, above: Number(this.above()) } : {}), ...(this.reason().trim() ? { reason: this.reason().trim() } : {}),
    };
    if (await this.work.run(this.sdk.post(RULES, { body }), this.say('added'), this.say('exists'))) this.adding.set(false);
  }

  protected async remove(rule: WriteRule): Promise<void> {
    const sure = await this.dialogs.confirm({ title: this.say('askRemove'), message: this.say('askRemoveText', { action: actionWords(rule.action_id) }), confirmText: this.say('remove'), variant: 'danger' });
    if (sure) await this.work.run(this.sdk.delete(`${RULES}/${encodeURIComponent(rule.id)}`), this.say('removed'));
  }

  private limit({ entity, field, above }: WriteRule): string {
    if (!entity || !field || above === null || above === undefined) return this.say('always');
    return this.say('above', { field: this.fields.of(entity, field), amount: this.format.number(above) });
  }

  private say(key: string, values?: Record<string, string>): string { return this.lang.translate(`aiGovernance.${key}`, values); }
}
