import { NgComponentOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, effect, signal, untracked } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { TranslatePipe } from '@attome/base';
import {
  FieldInputComponent, XrmBaseFormComponent, EngineFormBase, XrmTabDirective, recordTabDefs,
} from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';

type CompetitorsModule = typeof import('@attome/xrm/verticals/sales/competitors');
type PlaybooksModule = typeof import('@attome/xrm/verticals/sales/playbooks');
type CommissionModule = typeof import('@attome/xrm/verticals/commission');

/**
 * The form of a `opportunity` record.
 */
@Component({
  selector:   'xrm-opportunity-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgComponentOutlet, ReactiveFormsModule, XrmBaseFormComponent, XrmTabDirective, FieldInputComponent, TranslatePipe],
  templateUrl: './opportunity-form.component.html',
})
export class OpportunityFormComponent extends EngineFormBase {
  /** The sales pack's battle card panel (D25-T9), loaded on its own so a
   *  deployment without sales never fetches it; it hides itself when the deal
   *  has no competitor. */
  protected readonly competitorsPanel = signal<CompetitorsModule | null>(null);
  /** The sales pack's plays panel (D26-T2), loaded the same way; it hides
   *  itself when no play applies to the deal. */
  protected readonly playsPanel = signal<PlaybooksModule | null>(null);
  /** F10-T15: the commission estimator, loaded the same way; it hides
   *  itself for a reader on no commission plan. */
  protected readonly commissionPanel = signal<CommissionModule | null>(null);
  /** The deal's stage as last saved: the plays follow the saved deal, so an
   *  unsaved stage change does not reload them. */
  protected readonly savedStage = signal<string | null>(null);

  constructor() {
    super();
    import('@attome/xrm/verticals/sales/competitors').then(
      m => this.competitorsPanel.set(m),
      () => this.competitorsPanel.set(null),
    );
    import('@attome/xrm/verticals/sales/playbooks').then(
      m => this.playsPanel.set(m),
      () => this.playsPanel.set(null),
    );
    import('@attome/xrm/verticals/commission').then(
      m => this.commissionPanel.set(m),
      () => this.commissionPanel.set(null),
    );
    effect(() => {
      if (this.dirty()) return;
      const stage = this.recordValue()['stage'];
      untracked(() => this.savedStage.set(typeof stage === 'string' ? stage : null));
    });
  }

  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'details', label: this.lang.translate('xrmForm.tabs.details'), icon: 'las la-list-alt' },
      // D-773: the platform record tabs, rendered by <xrm-base-form>.
      ...recordTabDefs(this.name(), key => this.lang.translate(key)),
    ];
  }
}
