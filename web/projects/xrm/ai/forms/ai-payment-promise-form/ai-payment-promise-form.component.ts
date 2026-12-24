import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { EngineFormBase, FormSectionComponent, XrmBaseFormComponent, XrmTabDirective, recordTabDefs } from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';

import { AboutRecordsComponent } from '../about-records.component';

/** What a customer promised to pay, and by when (`ai_payment_promise`). */
@Component({
  selector: 'attome-ai-payment-promise-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AboutRecordsComponent, FormSectionComponent, ReactiveFormsModule, XrmBaseFormComponent, XrmTabDirective],
  templateUrl: './ai-payment-promise-form.component.html',
})
export class AiPaymentPromiseFormComponent extends EngineFormBase {
  protected override defineTabs(): XrmFormTabDef[] {
    const say = (key: string) => this.lang.translate(key);
    return [{ id: 'details', label: say('xrmForm.tabs.details'), icon: 'las la-list-alt' }, ...recordTabDefs(this.name(), say)];
  }
}
