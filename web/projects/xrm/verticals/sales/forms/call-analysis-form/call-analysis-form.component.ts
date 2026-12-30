import { ChangeDetectionStrategy, Component, computed } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import {
  FormSectionComponent, XrmBaseFormComponent, EngineFormBase, XrmTabDirective, recordTabDefs,
} from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';
import { CallPageComponent } from '@attome/xrm/callintel';

/**
 * The form of a `call_analysis` record.
 *
 * Hand-coded form for `call_analysis` (changesets/platform/0055-attome-callintel.json), on the shared base
 * form (D-773). It opens on the call itself (its recording, what was said, the
 * comments); the measured values stand in a tab of their own.
 */
@Component({
  selector:   'attome-call-analysis-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CallPageComponent, ReactiveFormsModule, XrmBaseFormComponent, XrmTabDirective, FormSectionComponent],
  templateUrl: './call-analysis-form.component.html',
})
export class CallAnalysisFormComponent extends EngineFormBase {
  /** The analysed call. */
  protected readonly call = computed(() => String(this.savedValues()['activity_id'] ?? ''));

  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'call', label: this.lang.translate('callPage.title'), icon: 'las la-phone' },
      { id: 'details', label: this.lang.translate('xrmForm.tabs.overview'), icon: 'las la-list-alt' },
      // D-773: the platform record tabs, rendered by <xrm-base-form>.
      ...recordTabDefs(this.name(), key => this.lang.translate(key)),
    ];
  }
}
