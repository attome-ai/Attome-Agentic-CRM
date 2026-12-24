import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { EngineFormBase, FormSectionComponent, XrmBaseFormComponent, XrmTabDirective, recordTabDefs } from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';

/** A model (`ai_model`): who offers it, how much it takes, what it costs. */
@Component({
  selector: 'attome-ai-model-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormSectionComponent, ReactiveFormsModule, XrmBaseFormComponent, XrmTabDirective],
  templateUrl: './ai-model-form.component.html',
})
export class AiModelFormComponent extends EngineFormBase {
  protected override defineTabs(): XrmFormTabDef[] {
    const say = (key: string) => this.lang.translate(key);
    return [{ id: 'details', label: say('xrmForm.tabs.details'), icon: 'las la-list-alt' }, ...recordTabDefs(this.name(), say)];
  }
}
