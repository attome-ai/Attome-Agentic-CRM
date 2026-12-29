import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { TranslatePipe } from '@attome/base';
import { FormSectionComponent, XrmBaseFormComponent, EngineFormBase, XrmTabDirective, recordTabDefs } from '@attome/xrm/core/entity';
import { RelatedGridComponent } from '@attome/xrm/core/entity/tabs';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';

/** Dedicated form for `knowledge_data_source`. Keeps the Knowledge Items
 * related grid the generic dispatcher gave this one entity. */
@Component({
  selector:   'xrm-knowledge-data-source-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe, ReactiveFormsModule, XrmTabDirective, XrmBaseFormComponent, FormSectionComponent, RelatedGridComponent],
  templateUrl: './knowledge-data-source-form.component.html',
})
export class KnowledgeDataSourceFormComponent extends EngineFormBase {
  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'general', label: this.lang.translate('xrmForm.tabs.overview'), icon: 'las la-list-alt' },
      { id: 'knowledge', label: this.lang.translate('xrmForm.entities.knowledgeDataItem'), icon: 'las la-table' },
      // D-773: the platform record tabs, rendered by <xrm-base-form>.
      ...recordTabDefs(this.name(), key => this.lang.translate(key)),
    ];
  }
}
