import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { RecordPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';

import { ShareListComponent } from './share-list.component';

const TABS = ['record', 'type'] as const;

/** What single people and teams were allowed or denied besides their roles: on one record, or on every record of a type. */
@Component({
  selector: 'xrm-record-shares',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, RecordPickerComponent, ShareListComponent, TranslatePipe, TypePickerComponent],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'recordShares.title' | translate" [lead]="'recordShares.lead' | translate" />
      <div role="tablist" [attr.aria-label]="'recordShares.title' | translate">
        @for (one of tabs; track one) {
          <button type="button" role="tab" [id]="'shares-tab-' + one" aria-controls="shares-panel" [attr.aria-selected]="shown() === one" (click)="go({ tab: one === 'record' ? null : one })">{{ 'recordShares.tabs.' + one | translate }}</button>
        }
      </div>
      <div id="shares-panel" class="page-stack" role="tabpanel" [attr.aria-labelledby]="'shares-tab-' + shown()">
        <div class="filter-bar">
          <xrm-type-picker class="search" testId="shares-type" [label]="'recordShares.type' | translate" [value]="entity() ?? null" (valueChange)="go({ entity: $event, record: null })" />
          @if (entity() && shown() === 'record') { <xrm-record-picker class="search" testId="shares-record" [entity]="entity()!" [label]="'recordShares.record' | translate" [value]="record() ?? null" (valueChange)="go({ record: $event })" /> }
        </div>
        @if (ready()) { <xrm-share-list [entity]="entity()!" [record]="shown() === 'record' ? record() ?? null : null" /> }
        @else { <base-message kind="empty" icon="las la-user-shield" [heading]="(shown() === 'record' ? 'recordShares.chooseRecord' : 'recordShares.chooseType') | translate" /> }
      </div>
    </section>
  `,
})
export class RecordSharesComponent {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly tab = input<string>();
  readonly entity = input<string>();
  readonly record = input<string>();

  protected readonly tabs = TABS;
  protected readonly shown = computed(() => TABS.find(one => one === this.tab()) ?? 'record');
  protected readonly ready = computed(() => !!this.entity() && (this.shown() === 'type' || !!this.record()));

  protected go(queryParams: Record<string, string | null>): void { void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge' }); }
}
