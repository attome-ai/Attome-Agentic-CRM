import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ReactiveFormsModule, type FormGroup } from '@angular/forms';
import { TranslatePipe } from '@attome/base';
import { EngineFormBase, FormSectionComponent, XrmBaseFormComponent, XrmTabDirective, recordTabDefs } from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';

import { CapabilityPickerComponent } from '../../components/capability-picker/capability-picker.component';
import { AiActionsService, type ActionSummary } from '../../services/ai-actions.service';
import { parseJsonIdArray } from '../../services/admin-ai.service';

/**
 * A pack of actions (`ai_capability_pack`) that agent policies share. `action_ids`
 * is a text field that holds a JSON array. A pack allows nothing by itself: its
 * actions reach an agent through a policy that names the pack.
 */
@Component({
  selector: 'attome-ai-capability-pack-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CapabilityPickerComponent, FormSectionComponent, ReactiveFormsModule, TranslatePipe, XrmBaseFormComponent, XrmTabDirective],
  templateUrl: './ai-capability-pack-form.component.html',
})
export class AiCapabilityPackFormComponent extends EngineFormBase {
  private readonly viewDestroyRef = inject(DestroyRef);

  readonly actions = signal<ActionSummary[]>([]);
  readonly catalogueLoaded = signal(false);
  /** What is ticked: always what the `action_ids` control holds. */
  readonly selectedIds = signal<string[]>([]);

  constructor() {
    super();
    // The control is there once the schema is, and the record is written into it later still.
    effect(() => {
      const form = this.form();
      untracked(() => this.follow(form));
    });
    // No actions is what a deployment without AI, or a person without the right to any, gets: no failure.
    inject(AiActionsService).listActions().pipe(takeUntilDestroyed(this.viewDestroyRef)).subscribe({
      next: actions => { this.actions.set(actions); this.catalogueLoaded.set(true); },
      error: () => this.catalogueLoaded.set(true),
    });
  }

  protected override defineTabs(): XrmFormTabDef[] {
    const say = (key: string) => this.lang.translate(key);
    return [{ id: 'details', label: say('xrmForm.tabs.details'), icon: 'las la-list-alt' }, ...recordTabDefs(this.name(), say)];
  }

  /** `markAsDirty()` first: the form reads whether it was changed when the value changes. */
  protected onSelectionChange(ids: string[]): void {
    const control = this.form().get('action_ids');
    control?.markAsDirty();
    control?.setValue(JSON.stringify(ids));
  }

  /** For a pack "no list" and "an empty list" are the same: it adds nothing. (For a policy they are not.) */
  private follow(form: FormGroup): void {
    const control = form.get('action_ids');
    if (!control) return;
    this.selectedIds.set(parseJsonIdArray(control.value) ?? []);
    control.valueChanges.pipe(takeUntilDestroyed(this.viewDestroyRef)).subscribe(value => this.selectedIds.set(parseJsonIdArray(value) ?? []));
  }
}
