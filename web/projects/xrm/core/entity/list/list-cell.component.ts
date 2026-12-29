import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { StatusComponent } from '@attome/base/ui';
import type { EntityRecord } from '@attome/xrm';
import { entityFormRoute, targetIn } from '@attome/xrm/core/entity/data';
import { ChoicePillComponent } from '@attome/xrm/core/generic/components';
import { resolveRouteTemplate } from '@attome/xrm/core/query/data';
import { EntityNamePipe, RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { CellText } from './cell-text';
import { ImageThumbComponent } from './field/image-thumb/image-thumb.component';
import { ListColumn, isLate } from './list-columns';

/** One value of a list: a state with its colour and icon, a person with their initials, a record that opens. */
@Component({
  selector: 'xrm-list-cell',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChoicePillComponent, EntityNamePipe, ImageThumbComponent, RecordNameComponent, RouterLink, StatusComponent, TranslatePipe],
  template: `
    @if (leads(); as address) {
      <a class="cell-link" dir="auto" [routerLink]="address.to" [queryParams]="address.id ? { id: address.id } : undefined"
         [title]="text()">{{ text() || (opens() ? (entity() | entityName) : '—') }}</a>
    } @else if (!text() && column().face !== 'picture') {
      <span class="muted" aria-hidden="true">—</span>
    } @else {
      @switch (column().face) {
        @case ('state') { <base-status [state]="first()" [label]="text()" /> }
        @case ('person') { <xrm-record-name [id]="first()" [name]="text()" avatar /> }
        @case ('choice') {
          @for (value of values(); track value) {
            <xrm-choice-pill [value]="value" [label]="word(value)" [style]="column().styles[value]" />{{ $last || column().styles[value] ? '' : ', ' }}
          }
        }
        @case ('picture') {
          <xrm-image-thumb [entityName]="entity()" [recordId]="record().id" [fieldName]="column().name" [value]="record().data[column().name]"
                           [label]="column().label" />
        }
        @case ('icon') { <i class="las {{ text() }}" [title]="text()" aria-hidden="true"></i> }
        @case ('colour') { <span class="swatch" [style.background]="text()" aria-hidden="true"></span> {{ text() }} }
        @default {
          @if (late()) {
            <span class="late" [title]="('states.overdue' | translate) + ' · ' + text()"><i class="las la-exclamation-circle" role="img" [attr.aria-label]="'states.overdue' | translate"></i> {{ brief() }}</span>
          } @else { <span dir="auto" [title]="text()">{{ brief() }}</span> }
        }
      }
    }
  `,
  styles: `
    .late { color: var(--color-danger); }
    .swatch { display: inline-block; inline-size: 1rem; block-size: 1rem; border: 1px solid var(--color-border); border-radius: .25rem; vertical-align: -.1875rem; }
  `,
})
export class ListCellComponent {
  private readonly words = inject(CellText);
  private readonly router = inject(Router);
  private readonly format = inject(LocalFormat);

  readonly entity = input.required<string>();
  readonly record = input.required<EntityRecord>();
  readonly column = input.required<ListColumn>();
  /** Whether it opens the record it stands in: the first column does. One without a value there goes by its type's name. */
  readonly opens = input(false);

  protected readonly text = computed(() => this.words.of(this.record(), this.column()));
  protected readonly brief = computed(() => this.words.brief(this.record(), this.column()));
  protected readonly values = computed(() => {
    const value = this.record().data[this.column().name];
    return (Array.isArray(value) ? value : value === null || value === undefined || value === '' ? [] : [value]).map(String);
  });
  protected readonly first = computed(() => this.values().at(0) ?? '');
  protected readonly late = computed(() => isLate(this.record(), this.column(), this.format));

  /** Where the cell leads: where the view says, to the record itself, or to the record it names. */
  protected readonly leads = computed(() => {
    const { route, face, shape } = this.column();
    const record = this.record();
    const own = route ? resolveRouteTemplate(route, record.data) : null;
    if (own) return { to: this.router.parseUrl(own), id: null };
    if (this.opens()) return record.id ? { to: entityFormRoute(this.entity()), id: record.id } : null;
    const type = face === 'record' ? targetIn(shape, record.data) : null;
    return type && this.first() ? { to: entityFormRoute(type), id: this.first() } : null;
  });

  protected word(value: string): string {
    const { name } = this.column();
    return this.words.of({ ...this.record(), data: { [name]: value } }, this.column());
  }
}
