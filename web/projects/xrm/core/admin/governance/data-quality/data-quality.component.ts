import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { PageHeaderComponent } from '@attome/base/ui';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { map } from 'rxjs';

import { DataQualityService, WAITING } from './data-quality.service';
import { QualityCleanupComponent } from './quality-cleanup.component';
import { QualityOverviewComponent } from './quality-overview.component';
import { QualityProblemsComponent } from './quality-problems.component';
import { QualityRulesComponent } from './quality-rules.component';
import { QualityTargetsComponent } from './quality-targets.component';

const TABS = ['overview', 'problems', 'rules', 'targets', 'cleanup'] as const;

/**
 * How good the stored data is (docs/data-quality.md): the scores, what is
 * wrong with which record, the rules and targets behind them, and clean-ups
 * of many records at once. `?type=` narrows all of it to one record type.
 */
@Component({
  selector: 'xrm-data-quality',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    PageHeaderComponent, QualityCleanupComponent, QualityOverviewComponent, QualityProblemsComponent, QualityRulesComponent, QualityTargetsComponent,
    TranslatePipe, TypePickerComponent,
  ],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'dataQuality.title' | translate" [lead]="'dataQuality.lead' | translate" />
      <div class="filter-bar">
        <xrm-type-picker class="search" testId="quality-type" [label]="'dataQuality.type' | translate" [placeholder]="'dataQuality.everyType' | translate"
                         [value]="type() ?? null" (valueChange)="show({ type: $event || null })" />
      </div>
      <div role="tablist" [attr.aria-label]="'dataQuality.title' | translate">
        @for (one of tabs; track one) {
          @let count = one === 'problems' ? waiting.value() : null;
          <button type="button" role="tab" [id]="'quality-tab-' + one" aria-controls="quality-panel" [attr.aria-selected]="shown() === one" [attr.data-tab]="one" (click)="open(one)">
            {{ 'dataQuality.tab.' + one | translate }}@if (count) { &ngsp;<span class="count">{{ format.number(count) }}</span> }</button>
        }
      </div>
      <div role="tabpanel" id="quality-panel" [attr.aria-labelledby]="'quality-tab-' + shown()">
        @switch (shown()) {
          @case ('overview') { <xrm-quality-overview [type]="type() ?? null" /> }
          @case ('problems') { <xrm-quality-problems [type]="type() ?? null" [state]="state()" [kind]="kind()" [mine]="mine() === '1'" (narrowed)="show($event)" (changed)="turn.set(turn() + 1)" /> }
          @case ('rules') { <xrm-quality-rules [type]="type() ?? null" /> }
          @case ('targets') { <xrm-quality-targets [type]="type() ?? null" /> }
          @case ('cleanup') { <xrm-quality-cleanup [type]="type() ?? null" /> }
        }
      </div>
    </section>
  `,
})
export class DataQualityComponent {
  private readonly service = inject(DataQualityService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly format = inject(LocalFormat);

  // All of these stand in the address.
  readonly tab = input<string>();
  readonly type = input<string>();
  /** The problems shown: which state, which kind, only one's own. */
  readonly state = input<string>();
  readonly kind = input<string>();
  readonly mine = input<string>();

  protected readonly tabs = TABS;
  protected readonly shown = computed(() => TABS.find(one => one === this.tab()) ?? 'overview');
  protected readonly turn = signal(0);
  /** How many problems somebody still has to look at. */
  protected readonly waiting = answerTo(() => `${this.type() ?? ''} ${this.turn()}`, () =>
    this.service.problems({ entity: this.type(), states: WAITING }, 1, 1).pipe(map(page => page.total)));

  protected open(tab: (typeof TABS)[number]): void { this.show({ tab: tab === 'overview' ? null : tab, state: null, kind: null, mine: null }); }

  protected show(queryParams: Record<string, string | null>): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge' });
  }
}
