import { ChangeDetectionStrategy, Component, effect, signal } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { TranslatePipe } from '@attome/base';
import {
  FieldInputComponent, XrmBaseFormComponent, EngineFormBase, XrmTabDirective, recordTabDefs,
} from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';
import { TemplatePreviewComponent } from '@attome/xrm/core/admin/template-preview';

/**
 * The form of a `docgen_template` record.
 */
@Component({
  selector:   'attome-docgen-template-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe, ReactiveFormsModule, XrmBaseFormComponent, XrmTabDirective, FieldInputComponent, TemplatePreviewComponent],
  templateUrl: './docgen-template-form.component.html',
})
export class DocgenTemplateFormComponent extends EngineFormBase {
  /** Z13-T9: the template as typed, for the preview. */
  protected readonly draft = signal({ body: '', entity: '' });

  constructor() {
    super();
    effect(onCleanup => {
      const form = this.form();
      const read = (): void => this.draft.set({
        body: String(form.get('body')?.value ?? ''),
        entity: String(form.get('entity')?.value ?? ''),
      });
      read();
      const changes = form.valueChanges.subscribe(read);
      onCleanup(() => changes.unsubscribe());
    });
  }

  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'details', label: 'Details', icon: 'las la-list-alt' },
      // D-773: the platform record tabs, rendered by <xrm-base-form>.
      ...recordTabDefs(this.name(), key => this.lang.translate(key)),
    ];
  }
}
