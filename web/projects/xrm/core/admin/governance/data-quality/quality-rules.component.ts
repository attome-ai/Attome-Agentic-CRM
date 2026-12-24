import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, type DataColumn, DataTableComponent, MenuComponent, RowActionsDirective } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { type Observable, firstValueFrom } from 'rxjs';

import { DataQualityService, type QualityRule, type RuleKind } from './data-quality.service';
import { QualityRuleFormComponent } from './quality-rule-form.component';
import { QualityWords } from './quality-words';

/** The rules a record should keep: they are counted in the scores and never stop anybody from saving. */
@Component({
  selector: 'xrm-quality-rules',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, MenuComponent, QualityRuleFormComponent, RowActionsDirective, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <div class="section-header"><p class="muted">{{ 'dataQuality.rulesLead' | translate }}</p>
      @if (rules.value()?.length) { <button type="button" class="btn btn-primary" data-rule-new (click)="form.set({ rule: null })">{{ 'dataQuality.addRule' | translate }}</button> }</div>
    @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    <base-data-table testId="quality-rules" sort="entity" [columns]="columns()" [rows]="rules.value()" [error]="rules.error()" (retry)="reload()"
                     [label]="'dataQuality.tab.rules' | translate" [emptyHeading]="'dataQuality.noRules' | translate" [emptyText]="'dataQuality.noRulesText' | translate">
      <ng-template [baseCell]="rules.value()" column="enabled" let-row>
        <input type="checkbox" role="switch" data-rule-on [attr.aria-label]="'dataQuality.ruleOn' | translate: { rule: row.expression }" [checked]="row.enabled" [disabled]="busy()" (change)="turnOn(row, $any($event.target))" />
      </ng-template>
      <ng-template [baseRowActions]="rules.value()" let-row>
        <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" testId="rule-menu" [label]="'ui.moreActions' | translate">
          <button type="button" role="menuitem" data-rule-edit (click)="form.set({ rule: row })">{{ 'dataQuality.change' | translate }}</button>
          <button type="button" role="menuitem" class="danger" data-rule-delete (click)="remove(row)">{{ 'dataQuality.delete' | translate }}</button>
        </base-menu>
      </ng-template>
      <button emptyAction type="button" class="btn btn-primary" data-rule-new (click)="form.set({ rule: null })">{{ 'dataQuality.addRule' | translate }}</button>
    </base-data-table>
    @if (form(); as open) { <xrm-quality-rule-form [rule]="open.rule" [type]="type()" (saved)="saved()" (closed)="form.set(null)" /> }
  `,
})
export class QualityRulesComponent {
  private readonly service = inject(DataQualityService);
  private readonly dialogs = inject(DialogService);
  private readonly words = inject(QualityWords);

  /** The only record type to show. */
  readonly type = input.required<string | null>();

  private readonly turn = signal(0);
  protected readonly rules = answerTo(() => `${this.type() ?? ''} ${this.turn()}`, () => this.service.rules(this.type()));
  /** The open form, of a rule to change or of a new one. */
  protected readonly form = signal<{ rule: QualityRule | null } | null>(null);
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<QualityRule>[]>(() => [
    { key: 'entity', label: this.words.say('type'), value: row => this.words.type(row.entity), note: row => (row.attribute ? this.words.field(row.entity, row.attribute) : '') },
    { key: 'expression', label: this.words.say('condition'), kind: 'code' },
    { key: 'dimension', label: this.words.say('checks'), value: row => this.words.dimension(row.dimension as RuleKind), choose: this.words.say('everyCheck') },
    { key: 'enabled', label: this.words.say('on') },
  ]);

  /** The switch saves at once; it shows what the server says, not the click. */
  protected turnOn(rule: QualityRule, field: HTMLInputElement): void {
    const enabled = field.checked;
    field.checked = !enabled;
    void this.send(this.service.updateRule(rule, { enabled }), enabled ? 'ruleOnNow' : 'ruleOffNow');
  }

  protected async remove(rule: QualityRule): Promise<void> {
    if (!await this.dialogs.confirm({
      title: this.words.say('deleteRule'), message: this.words.say('deleteRuleText', { rule: rule.expression }), confirmText: this.words.say('delete'), variant: 'danger',
    })) return;
    await this.send(this.service.removeRule(rule.id), 'ruleGone');
  }

  protected saved(): void {
    this.form.set(null);
    this.failed.set(null);
    this.done.set(this.words.say('ruleSaved'));
    this.reload();
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }

  private async send(request: Observable<unknown>, done: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.done.set(null);
    this.failed.set(null);
    try {
      await firstValueFrom(request, { defaultValue: undefined });
      this.done.set(this.words.say(done));
    } catch (error) {
      this.failed.set(this.words.fault(error));
    } finally {
      this.busy.set(false);
      this.reload();
    }
  }
}
