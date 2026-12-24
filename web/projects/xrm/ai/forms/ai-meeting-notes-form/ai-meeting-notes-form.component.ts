import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { EngineFormBase, FormSectionComponent, XrmBaseFormComponent, XrmTabDirective, recordTabDefs } from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';

import { AboutRecordsComponent } from '../about-records.component';

/** What was said and agreed in a meeting (`ai_meeting_notes`). */
@Component({
  selector: 'attome-ai-meeting-notes-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AboutRecordsComponent, FormSectionComponent, ReactiveFormsModule, XrmBaseFormComponent, XrmTabDirective],
  templateUrl: './ai-meeting-notes-form.component.html',
})
export class AiMeetingNotesFormComponent extends EngineFormBase {
  protected override defineTabs(): XrmFormTabDef[] {
    const say = (key: string) => this.lang.translate(key);
    return [{ id: 'details', label: say('xrmForm.tabs.details'), icon: 'las la-list-alt' }, ...recordTabDefs(this.name(), say)];
  }
}
