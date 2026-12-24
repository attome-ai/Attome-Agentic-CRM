import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ReactiveFormsModule, type FormGroup } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { EngineFormBase, FormSectionComponent, XrmBaseFormComponent, XrmTabDirective, recordTabDefs } from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';

import { CapabilityPickerComponent } from '../../components/capability-picker/capability-picker.component';
import { AdminAiService, parseJsonIdArray, type CapabilityPackRow, type KnowledgeSourceRow } from '../../services/admin-ai.service';
import { AiActionsService, type ActionSummary } from '../../services/ai-actions.service';

/**
 * An agent's policy (`ai_agent_policy`): how far it may go at most, how much it
 * may do, and which actions and which knowledge it may use.
 *
 * **No list and an empty list are not the same.** For `allowed_action_ids` and
 * `knowledge_source_refs`, `null` means "not narrowed by a list" and `[]` means
 * "nothing at all". The two switches write them, and nothing in this class ever
 * turns one into the other: no `?? []`, no `|| []`. Reading `[]` as `null` would
 * quietly open a policy somebody had closed.
 *
 * What is ticked while a switch is off is kept, but not written: turning the
 * switch on again brings it back.
 */
@Component({
  selector: 'attome-ai-agent-policy-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CapabilityPickerComponent, FormSectionComponent, MessageComponent, ReactiveFormsModule, RouterLink, TranslatePipe, XrmBaseFormComponent, XrmTabDirective],
  templateUrl: './ai-agent-policy-form.component.html',
})
export class AiAgentPolicyFormComponent extends EngineFormBase {
  private readonly format = inject(LocalFormat);
  private readonly viewDestroyRef = inject(DestroyRef);

  // The actions it may use (`allowed_action_ids`).
  readonly actions = signal<ActionSummary[]>([]);
  readonly catalogueLoaded = signal(false);
  readonly actionSelection = signal<string[]>([]);
  /** True when `allowed_action_ids` is a list, also an empty one. */
  readonly restrictActions = signal(false);

  // Packs of actions added to that list (`capability_pack_refs`).
  readonly packs = signal<CapabilityPackRow[]>([]);
  readonly packsLoaded = signal(false);
  readonly packSelection = signal<string[]>([]);

  // The knowledge it may look things up in (`knowledge_source_refs`).
  readonly sources = signal<KnowledgeSourceRow[]>([]);
  readonly sourcesLoaded = signal(false);
  readonly sourceSelection = signal<string[]>([]);
  /** True when `knowledge_source_refs` is a list, also an empty one. */
  readonly restrictSources = signal(false);

  /** How far it may go at most, as the form holds it now. */
  readonly riskCeiling = signal<string | null>(null);

  constructor() {
    super();
    // The controls are there once the schema is, and the record is written into them later still.
    effect(() => {
      const form = this.form();
      untracked(() => this.follow(form));
    });
    const admin = inject(AdminAiService);
    // No actions is what a deployment without AI, or a person without the right to any, gets: no failure.
    inject(AiActionsService).listActions().pipe(takeUntilDestroyed(this.viewDestroyRef)).subscribe({
      next: actions => { this.actions.set(actions); this.catalogueLoaded.set(true); },
      error: () => this.catalogueLoaded.set(true),
    });
    admin.listCapabilityPacks().pipe(takeUntilDestroyed(this.viewDestroyRef)).subscribe({
      next: packs => { this.packs.set(packs); this.packsLoaded.set(true); },
      error: () => this.packsLoaded.set(true),
    });
    admin.listKnowledgeSources().pipe(takeUntilDestroyed(this.viewDestroyRef)).subscribe({
      next: sources => { this.sources.set(sources); this.sourcesLoaded.set(true); },
      error: () => this.sourcesLoaded.set(true),
    });
  }

  protected override defineTabs(): XrmFormTabDef[] {
    const say = (key: string) => this.lang.translate(key);
    return [{ id: 'details', label: say('xrmForm.tabs.details'), icon: 'las la-list-alt' }, ...recordTabDefs(this.name(), say)];
  }

  /** On writes the ticked actions, also when there are none ("nothing"); off writes `null` ("not narrowed"). */
  onRestrictActionsChange(on: boolean): void {
    this.restrictActions.set(on);
    // A field with several choices: it takes the list itself, not a text.
    this.writeControl('allowed_action_ids', on ? [...this.actionSelection()] : null);
  }

  onActionSelectionChange(ids: string[]): void {
    this.actionSelection.set(ids);
    if (this.restrictActions()) this.writeControl('allowed_action_ids', ids);
  }

  /** Without any pack the field is empty: here "none" and "no list" are the same, no pack adds anything. */
  onPackToggle(id: string, event: Event): void {
    const next = toggled(this.packSelection(), id, event);
    this.packSelection.set(next);
    this.writeControl('capability_pack_refs', next.length ? JSON.stringify(next) : null);
  }

  protected packCount(pack: CapabilityPackRow): string {
    const count = parseJsonIdArray(pack.action_ids)?.length ?? 0;
    return this.lang.translate('aiPolicyForm.packCount', { count, n: this.format.number(count) });
  }

  /** The same rule as for the actions, written out again on purpose. This field is a text that holds the list. */
  onRestrictSourcesChange(on: boolean): void {
    this.restrictSources.set(on);
    this.writeControl('knowledge_source_refs', on ? JSON.stringify(this.sourceSelection()) : null);
  }

  onSourceSelectionChange(id: string, event: Event): void {
    const next = toggled(this.sourceSelection(), id, event);
    this.sourceSelection.set(next);
    if (this.restrictSources()) this.writeControl('knowledge_source_refs', JSON.stringify(next));
  }

  /** `markAsDirty()` first: the form reads whether it was changed when the value changes. */
  private writeControl(name: string, value: string | string[] | null): void {
    const control = this.form().get(name);
    control?.markAsDirty();
    control?.setValue(value);
  }

  private follow(form: FormGroup): void {
    // `getRawValue()`, not `value`: that one leaves out what this person may not change, and "left out" would read as "not narrowed".
    const read = () => this.read(form.getRawValue() as Record<string, unknown>);
    read();
    form.valueChanges.pipe(takeUntilDestroyed(this.viewDestroyRef)).subscribe(read);
  }

  /**
   * What is shown always follows the form's own values: after loading, saving,
   * reading again and every change. (A new policy starts with an empty list: it
   * allows nothing until somebody says what.)
   */
  private read(value: Record<string, unknown>): void {
    const ceiling = value['risk_ceiling'];
    this.riskCeiling.set(typeof ceiling === 'string' ? ceiling : null);

    const allowed = parseJsonIdArray(value['allowed_action_ids']);
    this.restrictActions.set(allowed !== null);
    if (allowed !== null) this.actionSelection.set(allowed);

    const packs = parseJsonIdArray(value['capability_pack_refs']);
    this.packSelection.set(packs === null ? [] : packs);

    const sources = parseJsonIdArray(value['knowledge_source_refs']);
    this.restrictSources.set(sources !== null);
    if (sources !== null) this.sourceSelection.set(sources);
  }
}

function toggled(current: string[], id: string, event: Event): string[] {
  const rest = current.filter(one => one !== id);
  return (event.target as HTMLInputElement).checked ? [...rest, id] : rest;
}
