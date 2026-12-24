import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { PageHeaderComponent } from '@attome/base/ui';
import { HeldQueueComponent, XrefSearchComponent } from '@attome/xrm/core/admin/governance/master-data';
import { GovernanceNavComponent } from '../nav/governance-nav.component';

/**
 * L1-T9 — `/xrm/admin/master-data`: the steward's page. Find a golden
 * record by a source system's id, and work the held queue. A golden
 * record's values, sources and pins are on its own form (the Golden record
 * tab).
 */
@Component({
  selector: 'xrm-master-data-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GovernanceNavComponent, HeldQueueComponent, PageHeaderComponent, TranslatePipe, XrefSearchComponent],
  styleUrl: '../governance.css',
  template: `
    <xrm-governance-nav />
    <base-page-header [heading]="'masterData.title' | translate" [lead]="'masterData.subtitle' | translate" />
    <section [attr.aria-label]="'masterData.xref.title' | translate">
      <h2>{{ 'masterData.xref.title' | translate }}</h2>
      <xrm-master-xref-search />
    </section>
    <section [attr.aria-label]="'masterData.held.title' | translate">
      <h2>{{ 'masterData.held.title' | translate }}</h2>
      <xrm-master-held-queue />
    </section>
  `,
})
export class MasterDataPageComponent {}
