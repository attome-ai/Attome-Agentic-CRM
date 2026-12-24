import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, MenuComponent, RowActionsDirective } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom } from 'rxjs';

import { DataQualityService, type QualityTarget, STANDARD } from './data-quality.service';
import { QualityTargetFormComponent } from './quality-target-form.component';
import { QualityWords } from './quality-words';

/** The record types that have to reach more, or less, than the standard. */
@Component({
  selector: 'xrm-quality-targets',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MenuComponent, QualityTargetFormComponent, RowActionsDirective, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <div class="section-header"><p class="muted">{{ standard() }}</p>
      @if (targets.value()?.length) { <button type="button" class="btn btn-primary" data-target-new (click)="form.set({ target: null })">{{ 'dataQuality.addTarget' | translate }}</button> }</div>
    @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    <base-data-table testId="quality-targets" rowKey="entity" sort="entity" [columns]="columns()" [rows]="targets.value()" [error]="targets.error()" (retry)="reload()"
                     [label]="'dataQuality.tab.targets' | translate" [emptyHeading]="'dataQuality.noTargets' | translate" [emptyText]="'dataQuality.noTargetsText' | translate">
      <ng-template [baseRowActions]="targets.value()" let-row>
        <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" testId="target-menu" [label]="'ui.moreActions' | translate">
          <button type="button" role="menuitem" data-target-edit (click)="form.set({ target: row })">{{ 'dataQuality.change' | translate }}</button>
          <button type="button" role="menuitem" data-target-standard (click)="remove(row)">{{ 'dataQuality.backToStandard' | translate }}</button>
        </base-menu>
      </ng-template>
      <button emptyAction type="button" class="btn btn-primary" data-target-new (click)="form.set({ target: null })">{{ 'dataQuality.addTarget' | translate }}</button>
    </base-data-table>
    @if (form(); as open) { <xrm-quality-target-form [target]="open.target" [type]="type()" [targets]="targets.value() ?? []" (saved)="saved()" (closed)="form.set(null)" /> }
  `,
})
export class QualityTargetsComponent {
  private readonly service = inject(DataQualityService);
  private readonly dialogs = inject(DialogService);
  private readonly words = inject(QualityWords);

  /** The only record type to show. */
  readonly type = input.required<string | null>();

  private readonly turn = signal(0);
  protected readonly targets = answerTo(() => `${this.type() ?? ''} ${this.turn()}`, () => this.service.targets(this.type()));
  /** The open form, of a target to change or of a new one. */
  protected readonly form = signal<{ target: QualityTarget | null } | null>(null);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  /** What every other record type has to reach. */
  protected readonly standard = computed(() => this.words.say('targetsLead', { score: this.words.score(STANDARD.threshold), days: this.words.count('days', STANDARD.solveDays) }));

  protected readonly columns = computed<DataColumn<QualityTarget>[]>(() => [
    { key: 'entity', label: this.words.say('type'), value: row => this.words.type(row.entity) },
    { key: 'threshold', label: this.words.say('threshold'), kind: 'number', written: row => this.words.score(row.threshold) },
    { key: 'issue_sla_days', label: this.words.say('solveWithin'), value: row => row.issue_sla_days ?? STANDARD.solveDays, written: row => this.words.count('days', row.issue_sla_days ?? STANDARD.solveDays) },
    { key: 'timeliness_days', label: this.words.say('upToDate'), written: row => this.words.count('days', row.timeliness_days!), wideOnly: true },
    { key: 'record_scoring', label: this.words.say('scoredEach'), kind: 'yes-no', wideOnly: true },
  ]);

  protected async remove(target: QualityTarget): Promise<void> {
    const type = this.words.type(target.entity);
    if (!await this.dialogs.confirm({ title: this.words.say('standardAsk', { type }), message: this.standard(), confirmText: this.words.say('backToStandard') })) return;
    this.done.set(null);
    this.failed.set(null);
    try {
      await firstValueFrom(this.service.removeTarget(target.entity), { defaultValue: undefined });
      this.done.set(this.words.say('targetGone', { type }));
    } catch (error) {
      this.failed.set(this.words.fault(error));
    }
    this.reload();
  }

  protected saved(): void {
    this.form.set(null);
    this.failed.set(null);
    this.done.set(this.words.say('targetSaved'));
    this.reload();
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }
}
