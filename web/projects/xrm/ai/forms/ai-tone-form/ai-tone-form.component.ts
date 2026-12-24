import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { EngineFormBase, FormSectionComponent, XrmBaseFormComponent, XrmTabDirective, recordTabDefs } from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';

/** A tone an agent can write in (`ai_tone`). */
@Component({
  selector: 'attome-ai-tone-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormSectionComponent, ReactiveFormsModule, XrmBaseFormComponent, XrmTabDirective],
  templateUrl: './ai-tone-form.component.html',
})
export class AiToneFormComponent extends EngineFormBase {
  protected override defineTabs(): XrmFormTabDef[] {
    const say = (key: string) => this.lang.translate(key);
    return [{ id: 'details', label: say('xrmForm.tabs.details'), icon: 'las la-list-alt' }, ...recordTabDefs(this.name(), say)];
  }
}
