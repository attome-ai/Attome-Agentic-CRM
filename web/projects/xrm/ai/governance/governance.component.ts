import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { PageHeaderComponent } from '@attome/base/ui';

import { AiApprovalFiguresComponent } from './approval-figures.component';
import { AiEvidenceComponent } from './evidence.component';
import { AiWriteRulesComponent } from './write-rules.component';

const TABS = ['rules', 'approvals', 'evidence'] as const;

/** Holding agents to account: what a second person approves, how those approvals go, and evidence for an audit. */
@Component({
  selector: 'xrm-ai-governance',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AiApprovalFiguresComponent, AiEvidenceComponent, AiWriteRulesComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'aiGovernance.title' | translate" [lead]="'aiGovernance.lead' | translate" />
      <div role="tablist" [attr.aria-label]="'aiGovernance.title' | translate">
        @for (one of tabs; track one) {
          <button type="button" role="tab" [id]="'governance-tab-' + one" aria-controls="governance-panel" [attr.data-tab]="one" [attr.aria-selected]="shown() === one" (click)="show(one)">{{ 'aiGovernance.tab.' + one | translate }}</button>
        }
      </div>
      <div id="governance-panel" role="tabpanel" [attr.aria-labelledby]="'governance-tab-' + shown()">
        @switch (shown()) {
          @case ('rules') { <xrm-ai-write-rules /> }
          @case ('approvals') { <xrm-ai-approval-figures /> }
          @case ('evidence') { <xrm-ai-evidence /> }
        }
      </div>
    </section>
  `,
})
export class AiGovernanceComponent {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly tab = input<string>();
  protected readonly tabs = TABS;
  protected readonly shown = computed(() => TABS.find(one => one === this.tab()) ?? 'rules');

  protected show(tab: string): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: tab === TABS[0] ? null : tab }, queryParamsHandling: 'merge' });
  }
}
