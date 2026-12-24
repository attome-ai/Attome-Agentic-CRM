import { ChangeDetectionStrategy, Component, booleanAttribute, computed, effect, inject, input, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { AddressPipe, MessageComponent } from '@attome/base/ui';
import type { FieldSchema } from '@attome/xrm';
import { isLongText, richTextToPlainText, targetOf } from '@attome/xrm/core/entity/data';
import { ListCellComponent, listColumns } from '@attome/xrm/core/entity/list';
import { QueryColumnDef, answerTo } from '@attome/xrm/core/query/data';

import { PageContext } from './page-context';
import { PageDataService, recordAddress } from './page-data.service';
import { PageNode, textProp } from './page-model';
import { factFields } from './page-parts';

/** The details of the page's record, or of a record one of its fields names. */
@Component({
  selector: 'xrm-page-facts',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddressPipe, ListCellComponent, MessageComponent, RouterLink, TranslatePipe],
  template: `
    <section class="card">
      @if ((heading() && !bare()) || leads()) {
        <div class="section-header">
          @if (heading() && !bare()) { <h2 dir="auto">{{ heading() }}</h2> } @else { <span></span> }
          @if (leads(); as address) { <a class="btn btn-sm" [routerLink]="$any(address | address)">{{ 'pageRuntime.open' | translate }}</a> }
        </div>
      }
      @if (answer.error(); as text) {
        <base-message kind="error" [text]="text" data-node-error (retry)="ctx.again()" />
      } @else if (!whose()) {
        <p class="muted" data-empty>{{ (ctx.recordId() ? 'pageRuntime.noLink' : 'pageRuntime.noRecord') | translate }}</p>
      } @else if (!entry() || !schema()) {
        <base-message kind="loading" [rows]="4" />
      } @else {
        <dl class="facts">
          @for (fact of facts(); track fact.column.name) {
            <dt>{{ fact.column.label }}</dt>
            <dd>
              @if (fact.text !== null) { <span class="long" dir="auto">{{ fact.text || '—' }}</span> }
              @else { <xrm-list-cell [entity]="whose()!.entity" [record]="entry()!" [column]="fact.column" [opens]="false" /> }
            </dd>
          }
        </dl>
      }
    </section>
  `,
  styles: `
    :host { display: contents; }
    .card { min-inline-size: 0; }
    .long { white-space: pre-line; }
  `,
})
export class PageFactsComponent {
  protected readonly ctx = inject(PageContext);
  private readonly data = inject(PageDataService);
  private readonly lang = inject(LangService);

  readonly node = input.required<PageNode>();
  /** Its title stands above it already: on its tab. */
  readonly bare = input(false, { transform: booleanAttribute });

  protected readonly heading = computed(() => textProp(this.node().props, 'title', this.ctx.arabic()));

  /** The record it shows; `null` without one, or while the page's own is on its way. */
  protected readonly whose = computed(() => {
    const entity = this.ctx.entity();
    const id = this.ctx.recordId();
    if (!entity || !id) return null;
    const by = this.node().binding?.record ?? 'current';
    if (by === 'current') return { entity, id, own: true };
    const field = this.ctx.schema()?.fields.find(each => each.id === by || each.name === by);
    const target = field && targetOf(field, this.ctx.record());
    const linked = field && this.ctx.record()?.[field.name];
    return target && linked ? { entity: target, id: String(linked), own: false } : null;
  }, { equal: (a, b) => a?.entity === b?.entity && a?.id === b?.id });

  protected readonly answer = answerTo(
    () => {
      this.ctx.turn();
      const whose = this.whose();
      return whose && !whose.own ? whose : null;
    },
    ({ entity, id }) => this.data.record(entity, id));
  protected readonly entry = computed(() => this.whose()?.own ? this.ctx.entry() : this.answer.value());
  protected readonly schema = computed(() => this.ctx.types().get(this.whose()?.entity ?? '') ?? null);
  protected readonly leads = computed(() => {
    const whose = this.whose();
    return whose && !whose.own && this.data.inApp ? recordAddress(whose.entity, whose.id) : null;
  });

  protected readonly facts = computed(() => {
    const schema = this.schema();
    const values = this.entry()?.data ?? {};
    const fields = factFields(schema, this.node().props?.fields);
    return listColumns(fields.map(asColumn), schema, this.lang).map((column, at) => ({
      column,
      // A list cuts a long text short; here it is read.
      text: isLongText(fields[at]) || fields[at].field_type === 'rich_text' ? inFull(values[column.name], fields[at]) : null,
    }));
  });

  constructor() {
    effect(() => {
      const entity = this.whose()?.entity;
      untracked(() => this.ctx.learn(entity));
    });
  }
}

function inFull(value: unknown, field: FieldSchema): string {
  const text = String(value ?? '');
  return field.field_type === 'rich_text' ? richTextToPlainText(text) : text;
}

function asColumn(field: FieldSchema): QueryColumnDef {
  return {
    name: field.name, display_name: field.display_name, data_type: field.field_type,
    is_visible: true, is_sortable: false, is_searchable: false, is_clickable: false, route_template: '',
  };
}
