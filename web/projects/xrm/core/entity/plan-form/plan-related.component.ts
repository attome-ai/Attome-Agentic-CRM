import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input, viewChild } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { MenuService } from '@attome/xrm/core/admin/data';
// Used only in @defer blocks, so a form without lists does not load them. `LineTableComponent` is a type everywhere else.
import { LineTableComponent } from '@attome/xrm/core/entity/line-table';
import { RelatedGridComponent } from '@attome/xrm/core/entity/tabs';
import { RecordNames } from '@attome/xrm/core/shipped-names';

import { labelIn } from './plan';
import type { PlanRelated } from './plan';

/**
 * The records on a form whose lookup holds the form's record: a short list,
 * or, when the form names its columns, a table that is part of the record.
 */
@Component({
  selector: 'xrm-plan-related',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LineTableComponent, MessageComponent, RelatedGridComponent, TranslatePipe],
  template: `
    @if (!bare()) { <h3 dir="auto">{{ name() }}</h3> }
    @if (lines(); as list) {
      @defer (on immediate) {
        <xrm-line-table #table [list]="list" [recordId]="recordId()" [name]="name()" />
      } @placeholder {
        <base-message kind="loading" [rows]="3" />
      }
    } @else if (recordId()) {
      @defer (on viewport) {
        <xrm-related-grid [entityName]="list().entity" [filters]="links()" [allowCreate]="true" />
      } @placeholder {
        <base-message kind="loading" [rows]="3" />
      }
    } @else {
      <p class="muted">{{ 'xrmForm.saveBeforeList' | translate }}</p>
    }
  `,
  styles: [`
    :host { display: block; margin-block-start: 1.25rem; }
    :host(:first-child) { margin-block-start: 0; }
    h3 { margin: 0 0 .5rem; font-size: var(--text-section); font-weight: 600; }
  `],
})
export class PlanRelatedComponent {
  private readonly lang = inject(LangService);
  private readonly menu = inject(MenuService);
  private readonly names = inject(RecordNames);

  readonly list = input.required<PlanRelated>();
  /** The record on the form; none while a new one is being filled in. */
  readonly recordId = input<string | null>(null);
  /** Something else names it: the section it is alone in. */
  readonly bare = input(false, { transform: booleanAttribute });

  private readonly table = viewChild<LineTableComponent>('table');
  /** Reading the record, this person may start with a new line. */
  readonly canAdd = computed(() => !!this.table()?.canAdd());

  protected readonly name = computed(() => {
    const { entity } = this.list();
    return labelIn(this.list(), this.lang.current(), key => this.lang.translate(key))
      || this.menu.listName(entity) || this.names.type(entity)?.name || '';
  });
  protected readonly links = computed(() => [{ field: this.list().via, value: this.recordId() ?? '' }]);
  protected readonly lines = computed(() => {
    const { entity, via, fields, editable, totals } = this.list();
    return fields?.length ? { entity, via, fields, editable, totals } : null;
  });

  add(): void { this.table()?.add(); }
}
