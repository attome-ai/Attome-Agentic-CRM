import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { AddressPipe } from '@attome/base/ui';
import { EntityNamePipe } from '@attome/xrm/core/shipped-names';
import { AREA_KEYS, type EntityChecklist, openItems } from './checklist';

/** What each record type of an app has, and what it still needs, with the page that puts it right. */
@Component({
  selector: 'xrm-app-checklist',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddressPipe, EntityNamePipe, RouterLink, TranslatePipe],
  template: `
    <p role="status" data-testid="checklist-sum">{{ (open() ? 'dataModel.checklistOpenItems' : 'dataModel.checklistReady') | translate: { count: open(), n: format.number(open()) } }}</p>
    @for (type of types(); track type.entity) {
      <h3>{{ type.entity | entityName }}</h3>
      <ul class="row-list">
        @for (item of type.items; track item.area) {
          <li [attr.data-area]="item.area" [attr.data-done]="item.done">
            <i [class]="item.done ? 'las la-check-circle' : item.required ? 'las la-exclamation-circle' : 'las la-info-circle'" [attr.data-tone]="item.done ? 'good' : item.required ? 'warning' : null" aria-hidden="true"></i>
            <span class="row-text"><span>{{ areas[item.area] | translate }}</span>
              @if (!item.done) { <span class="row-note">{{ (item.required ? 'dataModel.missing' : 'dataModel.optional') | translate }}</span> }</span>
            @if (!item.done) { <a class="btn btn-sm" [routerLink]="$any(item.fix | address)">{{ 'dataModel.fixIt' | translate }}</a> }
          </li>
        }
      </ul>
    }
  `,
  styles: `
    :host { display: grid; gap: .75rem; }
    p, h3 { margin: 0; }
    [data-tone='good'] { color: var(--color-success); }
    [data-tone='warning'] { color: var(--color-warning); }
    .row-list > li { padding-inline: 0; }
  `,
})
export class AppChecklistComponent {
  protected readonly format = inject(LocalFormat);
  protected readonly areas = AREA_KEYS;
  readonly types = input.required<readonly EntityChecklist[]>();
  readonly open = computed(() => openItems({ entities: [...this.types()] }));
}
