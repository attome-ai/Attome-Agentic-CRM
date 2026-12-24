import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import { ListCondition, conditionFields, isComplete } from '@attome/xrm/core/entity/shared';
import { ConditionsComponent } from './conditions.component';
import { ListQuery } from './list-query';

/** The conditions of a list, beside it. Every one must hold; they count once "Apply" is pressed. */
@Component({
  selector: 'xrm-filter-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConditionsComponent, ModalComponent, TranslatePipe],
  template: `
    <base-modal side [open]="open()" [heading]="'recordList.filter.heading' | translate" [lead]="'recordList.filter.lead' | translate"
                testId="filter-panel" (closed)="closed.emit()">
      <form id="list-filter" class="field-stack" (submit)="$event.preventDefault(); $event.stopPropagation(); apply()">
        <xrm-conditions [fields]="fields()" [known]="query().schema()?.fields ?? []" [(conditions)]="conditions" />
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" data-testid="filter-clear" (click)="clear()">{{ 'recordList.filter.clear' | translate }}</button>
        <button type="submit" form="list-filter" class="btn btn-primary" data-testid="filter-apply">{{ 'recordList.filter.apply' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class FilterPanelComponent {
  private readonly lang = inject(LangService);

  readonly query = input.required<ListQuery>();
  readonly open = input.required<boolean>();
  readonly closed = output<void>();

  readonly conditions = signal<readonly ListCondition[]>([]);

  protected readonly fields = computed(() => {
    const returned = this.query().returned();
    const columns = returned && !returned.ofOneType ? returned.columns.map(column => column.name) : null;
    return conditionFields(this.query().schema()?.fields ?? [], columns, this.lang.intlLocale());
  });

  constructor() {
    effect(() => {
      if (this.open()) untracked(() => this.conditions.set([...this.query().conditions()]));
    });
  }

  /** What is not filled in yet does not count. */
  apply(): void {
    this.query().narrow(this.conditions().filter(isComplete));
    this.closed.emit();
  }

  clear(): void {
    this.query().narrow([]);
    this.closed.emit();
  }
}
