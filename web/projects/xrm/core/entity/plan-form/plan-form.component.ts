import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ReactiveFormsModule } from '@angular/forms';
import { LangService, SdkService, TranslatePipe } from '@attome/base';
import {
  EngineFormBase, FieldInputComponent, XrmBaseFormComponent, XrmTabDirective, recordTabDefs,
} from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';
import type { FieldSchema } from '@attome/xrm';

import {
  CHANGE_DEBOUNCE_MS, FormHookAnswer, FormHookEvent, FormPlanShape, LaidOutTab, PlanSection,
  defaultPlan, gridClass, isLabelKey, layOut, rejectionText, sectionShown,
} from './plan';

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
  imports: [ReactiveFormsModule, XrmBaseFormComponent, XrmTabDirective, FieldInputComponent, TranslatePipe],
  styleUrls: ['../../../styles/xrm-form.css', './plan-form.component.css'],
  templateUrl: './plan-form.component.html',
})
export class PlanFormComponent extends EngineFormBase {
  /** The published form to lay the record out with; `null` for the entity's default form. */
  readonly formId = input<string | null>(null);

  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly destroy = inject(DestroyRef);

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
    return plan ? layOut(plan, text => this.labelOf(text)) : [];
  });

  protected readonly gridClass = gridClass;

  override ngOnInit(): void {
    const formId = this.formId();
    if (formId !== null) this.loadPlan(formId);
    super.ngOnInit();
  }

  private loadPlan(formId: string): void {
    this.sdk.get<FormPlanShape>(`/api/v1/model/forms/${encodeURIComponent(formId)}/plan`)
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe({
        next: plan => {
          this.publishedPlan.set(plan);
          this.openFirstTab();
        },
        error: (e: { message?: string }) => this.planError.set(e?.message ?? 'The form could not be loaded.'),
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

  /** A label that is a catalog key is shown translated; any other as written. */
  protected labelOf(label: string): string {
    return isLabelKey(label) ? this.lang.translate(label) : label;
  }

  /** The schema fields a section shows, in the plan's order; a field the schema lacks is skipped. */
  protected fieldsOf(section: PlanSection): FieldSchema[] {
    const all = this.schema()?.fields ?? [];
    return section.fields
      .map(field => all.find(f => f.name === field.attribute))
      .filter((f): f is FieldSchema => !!f);
  }

  /**
   * Whether a section shows: the schema has one of its fields (a field from a
   * pack the deployment lacks is skipped, and a section left with none is
   * hidden), and D24-T11's `any_filled` holds for the current values.
   */
  protected shown(section: PlanSection): boolean {
    return this.fieldsOf(section).length > 0 && sectionShown(section, this.recordValue());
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
      if (!answer?.rejection) super.save(duplicateReason, takeTheirs);
    });
  }
}
