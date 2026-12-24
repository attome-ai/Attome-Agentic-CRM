import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { EngineFormBase, FormSectionComponent, XrmBaseFormComponent, XrmTabDirective, recordTabDefs } from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';

import { AboutRecordsComponent } from '../about-records.component';

/** What the assistant put together before a meeting (`ai_meeting_brief`). */
@Component({
  selector: 'attome-ai-meeting-brief-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AboutRecordsComponent, FormSectionComponent, ReactiveFormsModule, XrmBaseFormComponent, XrmTabDirective],
  templateUrl: './ai-meeting-brief-form.component.html',
})
export class AiMeetingBriefFormComponent extends EngineFormBase {
  protected override defineTabs(): XrmFormTabDef[] {
    const say = (key: string) => this.lang.translate(key);
    return [{ id: 'details', label: say('xrmForm.tabs.details'), icon: 'las la-list-alt' }, ...recordTabDefs(this.name(), say)];
  }
}
