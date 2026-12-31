import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormGroup, ReactiveFormsModule } from '@angular/forms';
import { ApiError, SdkService } from '@attome/base';
import { EngineFormBase, RecordFactsComponent, XrmAsideDirective, XrmBaseFormComponent, XrmTabDirective, recordTabDefs } from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';
import { RuntimeFormAnswers, withoutPairs } from '@attome/xrm/core/entity/data';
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
 * An answer of theirs counts only while it is about the values on the form.
 */
@Component({
  selector: 'xrm-plan-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, PlanSectionComponent, RecordFactsComponent, XrmAsideDirective, XrmBaseFormComponent, XrmTabDirective],
  templateUrl: './plan-form.component.html',
})
export class PlanFormComponent extends EngineFormBase {
  /** The published form to lay the record out with; `null` for the entity's default form. */
  readonly formId = input<string | null>(null);

  private readonly sdk = inject(SdkService);
  private readonly runtimeForms = inject(RuntimeFormAnswers);
  private readonly destroy = inject(DestroyRef);
  protected override readonly placesEveryField = true;

  private readonly publishedPlan = signal<FormPlanShape | null>(null);
  /** The published form is not there any more: the default one takes its place. */
  private readonly formGone = signal(false);
  /** The published form's plan, or the default one built from the schema; none until it is there. */
  readonly plan = computed<FormPlanShape | null>(() => {
    if (this.formId() !== null && !this.formGone()) return this.publishedPlan();
    const schema = this.schema();
    return schema ? defaultPlan(this.name(), schema.fields) : null;
  });

  /** The plan's tabs with their sections; empty until the plan arrives. */
  readonly planTabs = computed<LaidOutTab[]>(() => {
    const plan = this.plan();
    return plan ? layOut(plan, named => this.labelOf(named)) : [];
  });

  override ngOnInit(): void {
    this.destroy.onDestroy(() => this.dropQuestion());
    super.ngOnInit();
    this.loadPlan();
  }

  /** Asks again for whatever could not be loaded. */
  override retry(): void {
    super.retry();
    if (!this.plan()) this.loadPlan();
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

  /** Beside the record, not after it. The page shows once both are there: without its plan it has no fields. */
  private loadPlan(): void {
    const formId = this.formId();
    if (formId === null) return;
    this.sdk.get<FormPlanShape>(`/api/v1/model/forms/${encodeURIComponent(formId)}/plan`)
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe({
        next: plan => {
          this.publishedPlan.set(plan);
          this.openFirstTab();
        },
        error: (e: ApiError) => {
          if (e.kind !== 'not_found') { this.loadFailure.set(e); return; }
          // The router opens the record again with the form there is now.
          if (this.runtimeForms.gone(this.name(), formId)) return;
          this.formGone.set(true);
          this.openFirstTab();
        },
      });
  }

  /** The base form chose its first tab before there was a plan with tabs. Nothing of the form shows yet. */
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
  /** What the extensions said last of the values on the form. */
  private readonly hookAnswer = signal<FormHookAnswer | null>(null);
  /** Their refusal, in the person's language. */
  readonly hookMessage = computed(() => {
    const answer = this.hookAnswer();
    return answer ? rejectionText(answer, this.lang.current()) : null;
  });
  /**
   * What they said of a stored record as it was opened, and the values that
   * was about. Reading a record changes nothing: what they set is filled in
   * once somebody edits it.
   */
  private atOpening: { answer: FormHookAnswer; sent: Record<string, unknown> } | null = null;
  private changeTimer: ReturnType<typeof setTimeout> | null = null;
  private filling = false;
  /** The form whose first values the extensions have seen. */
  private seen: FormGroup | null = null;
  /** Counts the questions: an answer to an earlier one is about values that are not on the form any more. */
  private hookTurn = 0;

  /**
   * Asks the server to run the entity's extensions for `event` on the form's
   * values, fills in what they set and shows a refusal. Resolves to the
   * answer, or `null` when the call failed (the save still runs the write
   * hooks on the server).
   */
  runHooks(event: FormHookEvent): Promise<FormHookAnswer | null> {
    this.dropQuestion();
    const turn = this.hookTurn;
    const sent = this.form().getRawValue() as Record<string, unknown>;
    return new Promise(resolve => {
      this.sdk.post<FormHookAnswer>(`/api/v1/${encodeURIComponent(this.name())}/form-hooks`, {
        body: { event, record_id: this.id(), values: sent, previous: this.record?.data ?? null },
      }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: answer => {
          this.hookEvents.set(answer.events);
          if (turn === this.hookTurn) this.take(answer, event, sent);
          resolve(answer);
        },
        error: () => resolve(null),
      });
    });
  }

  private take(answer: FormHookAnswer, event: FormHookEvent, sent: Record<string, unknown>): void {
    this.hookAnswer.set(answer);
    if (this.viewOnly()) return;
    if (event === 'load' && this.isEdit()) this.atOpening = { answer, sent };
    if (!this.atRest()) this.fillWith(answer, sent, event === 'load' && !this.isEdit());
  }

  private fillWith(answer: FormHookAnswer, sent: Record<string, unknown>, quietly = false): void {
    this.filling = true;
    this.fillIn(answer.changes, sent, quietly);
    this.filling = false;
  }

  /** Nobody waits any more for the answer to the last question, nor for the next one to be asked. */
  private dropQuestion(): void {
    this.hookTurn++;
    if (this.changeTimer) clearTimeout(this.changeTimer);
    this.changeTimer = null;
  }

  protected override onSchemaLoaded(): void { this.openFirstTab(); }
  protected override onStarted(): void { this.begin(); }

  /** The first time it was opened; after that it was saved or read again, and what was said before is over. */
  protected override onRecordLoaded(): void {
    if (this.seen !== this.form()) { this.begin(); return; }
    this.dropQuestion();
    this.atOpening = null;
    this.hookAnswer.set(null);
    this.scheduleChangeHooks();
  }

  /** The form has its first values: the extensions see them, and from now on what somebody changes. */
  private begin(): void {
    const form = this.form();
    this.seen = form;
    form.valueChanges.pipe(takeUntilDestroyed(this.destroy)).subscribe(() => this.scheduleChangeHooks());
    void this.runHooks('load');
  }

  /** After an edit, once typing pauses, when an extension listens. */
  private scheduleChangeHooks(): void {
    if (this.filling || !this.hookEvents().includes('change')) return;
    if (this.changeTimer) clearTimeout(this.changeTimer);
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null;
      // What is typed during a save is asked about after it, and what only came back from the server not at all.
      if (this.saving()) this.scheduleChangeHooks();
      else if (this.dirty()) void this.runHooks('change');
    }, CHANGE_DEBOUNCE_MS);
  }

  override edit(): void {
    super.edit();
    if (this.atOpening) this.fillWith(this.atOpening.answer, this.atOpening.sent);
  }

  /** The record is as it was opened again, and so is what was said of it. */
  override async stopEditing(): Promise<void> {
    await super.stopEditing();
    if (this.unsaved()) return;
    this.dropQuestion();
    this.hookAnswer.set(this.atOpening?.answer ?? null);
  }

  /** A before-save extension runs first, as part of the save; its refusal stops it, its values are saved with the rest. */
  override save(duplicateReason?: string, takeTheirs: readonly string[] = []): void {
    if (!this.canSave() || !this.hookEvents().includes('before_save')) {
      super.save(duplicateReason, takeTheirs);
      return;
    }
    this.beginSave();
    void this.runHooks('before_save').then(answer => {
      this.completeSave();
      if (answer?.rejection) this.goOn(null);
      else super.save(duplicateReason, takeTheirs);
    });
  }
}
