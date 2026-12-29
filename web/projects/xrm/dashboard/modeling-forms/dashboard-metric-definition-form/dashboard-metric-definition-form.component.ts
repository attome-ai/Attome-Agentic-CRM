import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { DayPipe, SdkService, TranslatePipe } from '@attome/base';
import { OutcomeComponent, StatusComponent, pageWork } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { EngineFormBase, FormSectionComponent, XrmBaseFormComponent, XrmTabDirective, recordTabDefs } from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';

/** Whoever may certify a metric. */
export const CERTIFY_PRIVILEGE = 'attome_metric.certify';

/**
 * The form of a metric: what it is, what it is built from, who looks after it,
 * and whether it is certified. That last part is no field of the form: it is
 * changed with its own button, by whoever may.
 */
@Component({
  selector:   'attome-dashboard-metric-definition-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DayPipe, FormSectionComponent, OutcomeComponent, ReactiveFormsModule, StatusComponent, TranslatePipe, XrmBaseFormComponent, XrmTabDirective],
  templateUrl: './dashboard-metric-definition-form.component.html',
})
export class DashboardMetricDefinitionFormComponent extends EngineFormBase {
  private readonly sdk = inject(SdkService);
  private readonly access = inject(AccessService);

  protected readonly about = ['name', 'key', 'description', 'source_kind', 'query_ref', 'formula', 'unit', 'direction', 'period', 'owner_ref', 'parent_ref', 'weight'];
  protected readonly built = ['entity_logicalname', 'aggregate', 'measure_attribute', 'date_attribute', 'filter_expression', 'dimension_attributes', 'calendar_kind', 'week_start'];
  protected readonly governed = ['steward_ref', 'review_due', 'glossary_term_ref', 'visible_role_keys'];
  protected readonly work = pageWork();

  /** As stored; a save never changes it. */
  readonly certified = computed(() => this.recordValue()['certified'] === true);
  readonly certifiedAt = computed(() => {
    const at = this.recordValue()['certified_at'];
    return typeof at === 'string' ? at : null;
  });
  readonly canCertify = computed(() => this.isEdit() && this.access.hasPrivilege(CERTIFY_PRIVILEGE));

  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'details', label: this.lang.translate('xrmForm.tabs.overview'), icon: 'las la-list-alt' },
      ...recordTabDefs(this.name(), key => this.lang.translate(key)),
    ];
  }

  /** Certifies the metric, or takes that back. */
  async setCertified(certified: boolean): Promise<void> {
    const done = await this.work.run(this.sdk.post(`/api/v1/metrics/${encodeURIComponent(this.id() ?? '')}/certify`, { body: { certified } }));
    if (done) this.readAgain();
  }
}
