import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ReactiveFormsModule } from '@angular/forms';
import { ApiError, SdkService } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { EngineFormBase, RecordFactsComponent, XrmAsideDirective, XrmBaseFormComponent, XrmTabDirective, recordTabDefs } from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';
import { withoutPairs } from '@attome/xrm/core/entity/data';
import type { FieldSchema } from '@attome/xrm';

import {
  CHANGE_DEBOUNCE_MS, FormHookAnswer, FormHookEvent, FormPlanShape, LaidOutTab, PlanSection,
  defaultPlan, labelIn, layOut, rejectionText, sectionShown,
} from './plan';
import type { Labelled } from './plan';
import { PlanSectionComponent } from './plan-section.component';

/**
 * A12-T5: the record form of an entity switched to a published metadata form
 * (`forms.runtime_entities`). The layout (tabs, sections, columns, which
 * fields) comes from the form's render plan; everything else is the shared
 * base form every hand-written form has (header actions, rules, conflicts,
 * duplicates, the platform record tabs), so switching an entity loses none
 * of it. Without a form id it lays out the default form (`defaultPlan`), so an
 * entity nobody has designed a form for still opens. A12-T4's extension hooks
 * run on load, on a typing pause and before a save; the save itself still runs the write hooks on the server.
 */
@Component({
  selector: 'xrm-plan-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, MessageComponent, PlanSectionComponent, RecordFactsComponent, XrmAsideDirective, XrmBaseFormComponent, XrmTabDirective],
  templateUrl: './plan-form.component.html',
})
export class PlanFormComponent extends EngineFormBase {
  /** The published form to lay the record out with; `null` for the entity's default form. */
  readonly formId = input<string | null>(null);

  private readonly sdk = inject(SdkService);
  private readonly destroy = inject(DestroyRef);
  protected override readonly placesEveryField = true;

  private readonly publishedPlan = signal<FormPlanShape | null>(null);
  /** The published form's plan, or the default one built from the schema. */
  readonly plan = computed<FormPlanShape | null>(() => {
    if (this.formId() !== null) return this.publishedPlan();
    const schema = this.schema();
    return schema ? defaultPlan(this.name(), schema.fields) : null;
  });
  readonly planError = signal<string | null>(null);

  /** The plan's tabs with their sections; empty until the plan arrives. */
  readonly planTabs = computed<LaidOutTab[]>(() => {
    const plan = this.plan();
    return plan ? layOut(plan, named => this.labelOf(named)) : [];
  });

  override ngOnInit(): void {
    const formId = this.formId();
    if (formId !== null) this.loadPlan(formId);
    super.ngOnInit();
  }

  /** The sections of each tab with something in them, their names and fields. */
  private readonly filled = computed(() => this.planTabs().map(tab => ({
    id: tab.id,
    sections: tab.sections
      .map(section => ({ section, heading: this.labelOf(section), fields: this.fieldsOf(section) }))
      .filter(drawn => drawn.fields.length > 0 || !!drawn.section.related?.length),
  })));
  /**
   * A record that is made of lines is read by them: they have the page, and
   * the sections of fields stand beside them. While it is changed, everything
   * stands in the tab as planned.
   */
  private readonly beside = computed(() => {
    const first = this.filled().at(0)?.sections ?? [];
    const lines = first.some(({ section }) => section.related?.some(list => list.fields?.length));
    return lines && this.atRest() ? first.filter(({ section }) => !section.related?.length) : [];
  });
  /** Those sections as cards. What the record is called stands over its page already. */
  protected readonly cards = computed(() => {
    const name = this.schema()?.primary_name_attribute ?? 'name';
    return this.beside().map(part => ({ ...part, fields: part.fields.filter(field => field.name !== name) }));
  });
  protected readonly drawn = computed(() => this.filled().map(tab => ({
    id: tab.id, sections: tab.sections.filter(part => !this.beside().includes(part)),
  })));

  protected reloadPlan(): void {
    const formId = this.formId();
    this.planError.set(null);
    if (formId !== null) this.loadPlan(formId);
  }

  private loadPlan(formId: string): void {
    this.sdk.get<FormPlanShape>(`/api/v1/model/forms/${encodeURIComponent(formId)}/plan`)
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe({
        next: plan => {
          this.publishedPlan.set(plan);
          this.openFirstTab();
        },
        error: (e: ApiError) => this.planError.set(this.lang.errorText(e)),
      });
  }

  /** The base form chose its first tab before the plan's tabs existed. */
  private openFirstTab(): void {
    this.activeTab.set(this.tabs()[0]?.id ?? 'plan-0');
  }

  protected override defineTabs(): XrmFormTabDef[] {
    return [
      ...this.planTabs().map(tab => ({ id: tab.id, label: tab.label, icon: 'las la-list-alt' })),
      ...recordTabDefs(this.name(), key => this.lang.translate(key)),
    ];
  }

  /** What a tab or a section is called in the reader's language. */
  private labelOf(named: Labelled): string {
    return labelIn(named, this.lang.current(), key => this.lang.translate(key));
  }

  /** The schema fields a section shows, in the plan's order; one the schema lacks (its pack is not here) is skipped. */
  private fieldsOf(section: PlanSection): FieldSchema[] {
    const all = this.schema()?.fields ?? [];
    return withoutPairs(section.fields.map(field => all.find(f => f.name === field.attribute)).filter(f => !!f));
  }

  /** D24-T11: whether a section shows: for the values on the form, or for what the server refused in it. */
  protected shown(section: PlanSection): boolean {
    return sectionShown(section, this.recordValue()) || section.fields.some(field => this.serverFieldErrors().has(field.attribute));
  }

  // ── A12-T4: extension hooks ───────────────────────────────────────────────

  /** The form events with an extension on this entity (from the last answer). */
  readonly hookEvents = signal<readonly FormHookEvent[]>([]);
  /** The extensions' last refusal, in the person's language. */
  readonly hookMessage = signal<string | null>(null);
  private changeTimer: ReturnType<typeof setTimeout> | null = null;
  private applyingHook = false;
  private loadHookRan = false;

  /**
   * Asks the server to run the entity's extensions for `event` on the form's
   * values, fills in what they set and shows a refusal. Resolves to the
   * answer, or `null` when the call failed (the save still runs the write
   * hooks on the server).
   */
  runHooks(event: FormHookEvent): Promise<FormHookAnswer | null> {
    const form = this.form();
    return new Promise(resolve => {
      this.sdk.post<FormHookAnswer>(`/api/v1/${encodeURIComponent(this.name())}/form-hooks`, {
        body: {
          event,
          record_id: this.id(),
          values: form.getRawValue() as Record<string, unknown>,
          previous: this.record?.data ?? null,
        },
      }).subscribe({
        next: answer => {
          this.hookEvents.set(answer.events);
          const changes = Object.entries(answer.changes).filter(([name]) => form.contains(name));
          if (changes.length) {
            this.applyingHook = true;
            for (const [name, value] of changes) {
              const control = form.get(name);
              control?.setValue(value);
              control?.markAsDirty();
            }
            this.applyingHook = false;
          }
          this.hookMessage.set(rejectionText(answer, this.lang.current()));
          resolve(answer);
        },
        error: () => resolve(null),
      });
    });
  }

  protected override onSchemaLoaded(): void {
    if (this.formId() === null) this.openFirstTab();
    queueMicrotask(() => {
      if (!this.id()) this.runLoadHook();
      this.form().valueChanges.pipe(takeUntilDestroyed(this.destroy)).subscribe(() => this.scheduleChangeHooks());
    });
  }

  protected override onRecordLoaded(): void {
    this.runLoadHook();
  }

  /** `load` runs once, when the form first has its values; not again after a save or reload. */
  private runLoadHook(): void {
    if (this.loadHookRan) return;
    this.loadHookRan = true;
    void this.runHooks('load');
  }

  /** After an edit, once typing pauses, when an extension listens. */
  private scheduleChangeHooks(): void {
    if (this.applyingHook || !this.hookEvents().includes('change')) return;
    if (this.changeTimer) clearTimeout(this.changeTimer);
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null;
      void this.runHooks('change');
    }, CHANGE_DEBOUNCE_MS);
  }

  /** A before-save extension runs first; its refusal stops the save, its values are saved with the rest. */
  override save(duplicateReason?: string, takeTheirs: readonly string[] = []): void {
    if (!this.hookEvents().includes('before_save')) {
      super.save(duplicateReason, takeTheirs);
      return;
    }
    void this.runHooks('before_save').then(answer => {
      if (answer?.rejection) this.goOn(null);
      else super.save(duplicateReason, takeTheirs);
    });
  }
}
