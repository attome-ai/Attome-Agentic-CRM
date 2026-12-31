import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, contentChildren, effect, inject, input, model, signal,
  untracked, viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe, UnsavedWork, inRow } from '@attome/base';
import { CopyComponent, MessageComponent, StatusComponent } from '@attome/base/ui';
import type { LookupOptions } from '@attome/xrm';
import { EntityRouteRegistry, EntityService, RECORD_PAGE, changesWithRecord, daysLeft, fieldShape, isRecordTab, targetOf, type RecordPage } from '@attome/xrm/core/entity/data';
// Used only in a @defer block, like the record's latest: fetched once the record shows.
import { DuplicateBannerComponent } from '@attome/xrm/core/entity/duplicates';
import { FieldInputComponent, FieldValueComponent } from '@attome/xrm/core/entity/fields';
import {
  ConflictDialogComponent, RecordTagsComponent, XRM_FIELD_POLICY, actionAllowed, type Outcome, type XrmFieldPolicy,
} from '@attome/xrm/core/entity/kit';
import { RecordLatestComponent } from '@attome/xrm/core/entity/record-activity';
import { QueryService, answerTo } from '@attome/xrm/core/query/data';
import { map } from 'rxjs';
import { PendingTimersComponent } from '../../pending-timers/pending-timers.component';
import { PredictionBannerComponent } from '../../prediction-banner/prediction-banner.component';
import { RecordChangedBannerComponent } from '../../record-changed-banner/record-changed-banner.component';
import { RecordTabPanelsComponent } from '../../record-tabs/record-tab-panels.component';
import { changesCounts, isCounted, tabCounts } from '../../record-tabs/tab-counts';
import { RecordAncestorsComponent } from '../../record-tree/record-ancestors.component';
import { StageBarComponent } from '../../stage-bar/stage-bar.component';
import { type BarStep, StepBarComponent } from '../../stage-bar/step-bar.component';
import { EngineFormBase } from '../xrm-form.base';
import { PageActions } from './page-actions';
import { type HeadFact, headFacts, headState, headSteps } from './record-head';
import { RecordToolsComponent } from './record-tools.component';
import { TabStripComponent } from './tab-strip.component';
import { XrmAsideDirective } from './xrm-aside.directive';
import { XrmTabDirective } from './xrm-tab.directive';

/** From so many days on a day is only named, not counted to. */
const FAR = 60;

/**
 * D-773: the template half of the base form. Every entity form extends
 * `EngineFormBase` (behaviour) and wraps its own content in this component
 * (the page around it and every platform feature), because an Angular
 * component inherits its parent's code but not its template:
 *
 * ```html
 * <xrm-base-form [form]="this" [formGroup]="form()">
 *   <ng-template xrmTab="details">…this form's own sections and fields…</ng-template>
 *   <ng-template xrmTab="versions" lazy>…</ng-template>   <!-- one per custom tab; lazy: drawn once it is opened -->
 *   <ng-template xrmAside>…cards…</ng-template>   <!-- beside the first tab, while the record is read -->
 *   <span class="chip" xrmRecordMark>…</span>   <!-- beside the record's name -->
 *   <span xrmHeaderMeta>…</span>             <!-- under the record's name -->
 *   <button xrmHeaderActions>…</button>      <!-- before Edit; one or two at most -->
 *   <button role="menuitem" xrmMoreActions>…</button>   <!-- first in the More menu -->
 *   <div xrmOperations>…</div>               <!-- between the messages and the tabs -->
 * </xrm-base-form>
 * ```
 *
 * A saved record opens to be read: its name and state, a line of what
 * matters about it, one "Edit" button, everything else under "More", and
 * beside the first tab what happened last. What
 * names the record is the form's (`EngineFormBase.titleOf`). What its type can
 * do with it (issue an invoice) stands there too, without the form's help
 * (`EntityRouteOverride.recordActions`).
 *
 * `[formGroup]` sits on this element, in the form's own template, so the
 * projected fields' `ControlContainer` lookups (which walk the template that
 * declares them) find it.
 *
 * Tab bodies are `<ng-template xrmTab>`, never plain projected content:
 * projected content is created at once, while the schema is still loading
 * and the form group is still empty, so a static `formControlName` there
 * would throw. A template is stamped only after the schema has loaded.
 * Record tabs render through `<xrm-record-tab-panels>`.
 *
 * Holds no state of the record: it reads the host form's signals and calls
 * its methods. A platform feature added here reaches every form.
 *
 * D-789 section 5: provides `XRM_FIELD_POLICY` (the business-rule locks,
 * live rule messages and save refusals of the host form) to its content, so
 * every projected `attome-field-input` and `*xrmFieldVisible` hides or locks
 * itself. Content projected into this element resolves its providers
 * (`providers`, not `viewProviders`), as it already resolves the
 * `FormGroupDirective` on this element. `RECORD_PAGE` is the host form itself,
 * for what is saved with the record without being one of its fields.
 */
@Component({
  selector: 'xrm-base-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(keydown.control.s)': 'saveByKey($event)', '(keydown.meta.s)': 'saveByKey($event)' },
  imports: [
    ConflictDialogComponent, CopyComponent, DuplicateBannerComponent, FieldInputComponent, FieldValueComponent, MessageComponent, NgTemplateOutlet, PendingTimersComponent,
    PredictionBannerComponent, RecordAncestorsComponent, RecordChangedBannerComponent, RecordLatestComponent, RecordTabPanelsComponent, RecordTagsComponent, RecordToolsComponent, RouterLink,
    StageBarComponent, StatusComponent, StepBarComponent, TabStripComponent, TranslatePipe,
  ],
  styleUrl: './xrm-base-form.component.css',
  templateUrl: './xrm-base-form.component.html',
  providers: [{ provide: XRM_FIELD_POLICY, useFactory: fieldPolicyOfBaseForm }, { provide: RECORD_PAGE, useFactory: pageOfBaseForm }],
})
export class XrmBaseFormComponent {
  protected readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);
  private readonly injector = inject(Injector);
  private readonly registry = inject(EntityRouteRegistry);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** The host form (`[form]="this"`). */
  readonly form = input.required<EngineFormBase>();
  /** Prefix of the tab and panel ids (`<prefix>-tab-<id>`, `<prefix>-panel-<id>`). */
  readonly idPrefix = input('entity');
  /** Render `<xrm-record-tab-panels>` for the platform record tabs. */
  readonly recordTabs = input(true);
  /** An extra reason the Save button is disabled (e.g. a deactivated account). */
  readonly saveDisabled = input(false);
  /** Catalog key of the Save button's label, when saving does something of its own. */
  readonly saveLabel = input<string | null>(null);
  /** False while the form still waits for something of its own (a designed form's plan): nothing of it shows before that. */
  readonly ready = input(true);
  /** A read-only form (e.g. API keys, D-535): nothing on it changes the record. */
  readonly readOnly = input(false);

  private readonly tabTemplates = contentChildren(XrmTabDirective);
  /** What the form shows beside its first tab. */
  protected readonly besides = contentChildren(XrmAsideDirective);
  private readonly editButton = viewChild<ElementRef<HTMLButtonElement>>('editButton');

  /** What came of something done with the record. A form with actions of its own says theirs here too. */
  readonly outcome = model<Outcome | null>(null);
  protected readonly icons = { good: 'las la-check-circle', info: 'las la-info-circle', danger: 'las la-exclamation-circle' };

  /** The form's tabs; a record that is not saved yet has only the form's own. */
  readonly tabs = computed(() => {
    const form = this.form();
    return form.isEdit() ? form.tabs() : form.tabs().filter(tab => !isRecordTab(tab.id));
  });
  /** The form's own tab bodies: `xrmTab` templates whose id `defineTabs()` declared. */
  readonly tabPanels = computed(() => {
    const declared = new Set(this.form().tabs().map(tab => tab.id));
    return this.tabTemplates().filter(tab => declared.has(tab.xrmTab()));
  });

  /** The tabs somebody has looked at. */
  protected readonly opened = signal<ReadonlySet<string>>(new Set());

  /** How often a tab was left where something counted may have been added. */
  private readonly leftTabs = signal(0);
  /** How many activities, messages, files and notes there are, once the record shows. */
  protected readonly counts = answerTo(
    () => {
      const form = this.form();
      const [id, tabs] = [form.id(), this.recordTabs() && form.schema() ? this.tabs().map(tab => tab.id).filter(isCounted).join() : ''];
      return id && tabs ? { entity: form.name(), id, tabs, turn: this.leftTabs() } : null;
    },
    ({ entity, id, tabs }) => tabCounts(this.injector.get(EntityService), entity, id, tabs.split(',')),
  );

  protected readonly changeable = computed(() => !this.readOnly() && !this.form().viewOnly());
  protected readonly copyable = computed(() => !this.readOnly() && actionAllowed(this.form().schema()?.allowed_actions, 'create'));
  /** What happens to a record of this type is kept, and this person may see it. */
  protected readonly keepsTime = computed(() => this.recordTabs() && this.tabs().some(tab => tab.id === 'timeline'));
  /** The record is read, on its first tab, and there is something to put beside it. */
  protected readonly hasAside = computed(() => {
    const form = this.form();
    return form.atRest() && form.activeTab() === this.tabPanels().at(0)?.xrmTab() && (this.besides().length > 0 || this.keepsTime());
  });

  /** What the record's type lets a person do with it. */
  protected readonly actions = new PageActions({
    form: () => this.form(), atRest: () => this.form().atRest(), made: () => this.made.value() === true, say: outcome => this.tell(outcome),
  });

  private readonly shown = (field: string): boolean => !this.form().isHidden(field);
  protected readonly facts = computed(() => headFacts(this.form().schema()?.fields ?? [], this.form().savedValues(), this.shown, this.form().title()));
  protected readonly state = computed(() => headState(this.form().schema()?.fields ?? [], this.form().savedValues(), this.shown));
  /** M7-T2: the entity holds a stage (it may have a published stage process). */
  protected readonly hasStage = computed(() => (this.form().schema()?.fields ?? []).some(field => field.name === 'stage'));

  /** A17-T5: records of this type stand in a tree: its one link to its own type makes it, or the one of several that is marked. */
  protected readonly inTree = computed(() => {
    const own = (this.form().schema()?.fields ?? []).filter(field => targetOf(field) === this.form().name());
    return own.length === 1 || own.some(field => (field.options as Partial<LookupOptions> | null)?.hierarchy);
  });

  /** How far it is on the way its type declares. */
  private readonly way = computed(() => {
    const form = this.form();
    const values = form.savedValues();
    const declared = form.isEdit() ? this.registry.get(form.name())?.recordSteps?.(values) : null;
    return declared ? headSteps(declared, form.schema()?.fields ?? [], values, this.lang.current(), this.shown) : null;
  });
  private readonly becomes = computed(() => this.registry.get(this.form().name())?.becomes);
  /** Whether what comes of it (a quote's order) is there, asked once it has come that far. */
  private readonly made = answerTo(
    () => {
      const [becomes, id, version] = [this.becomes(), this.form().id(), this.form().loadedVersion()];
      return becomes && id && this.way()?.at(-1)?.state === 'now' ? { ...becomes, id, version } : null;
    },
    ({ entity, via, id }) => this.injector.get(QueryService).execute({ entity, page: 1, page_size: 1, filters: [{ field: via, op: 'eq', value: id }] })
      .pipe(map(({ data }) => data.records.length > 0)),
  );
  protected readonly steps = computed(() => {
    const [way, becomes, made] = [this.way(), this.becomes(), this.made.value() === true];
    if (!way || !becomes) return way;
    const last: BarStep = { code: becomes.entity, label: this.lang.translate(becomes.stepKey), state: made ? 'now' : 'ahead' };
    return [...(made ? way.map((step): BarStep => ({ ...step, state: 'done' })) : way), last];
  });

  /** The days until the one that stands under the record's name; null when it is far, or nobody waits for it. */
  protected daysTo({ field }: HeadFact): number | null {
    const days = daysLeft(this.form().savedValues(), fieldShape(field), this.format);
    return days !== null && days <= FAR ? days : null;
  }

  /** A field's name on the form. */
  readonly labelOf = (name: string): string => this.form().label(name);
  /** A16-T3: the merged-over attributes' display names. */
  readonly mergedFields = computed(() => inRow(this.form().mergedOver().map(this.labelOf), this.lang));
  /** What a refused save said of each field, under the names on the form. */
  readonly fieldFailures = computed(() =>
    [...this.form().serverFieldErrors()].map(([name, message]) => ({ name, label: this.labelOf(name), message })));
  /** The fields that keep it from being saved. The controls are no signals; `recordValue` changes with them. */
  protected readonly faultyFields = computed(() => {
    const form = this.form();
    form.recordValue();
    if (!form.validationError()) return [];
    return (form.schema()?.fields ?? []).filter(({ name }) => form.form().get(name)?.invalid).map(({ name }) => ({ name, label: this.labelOf(name) }));
  });

  constructor() {
    inject(UnsavedWork).watch(() => this.form().hasUnsavedChanges());
    // The button that was pressed is gone once a change is saved or dropped: the keyboard goes on from "Edit".
    let reading: boolean | null = null;
    effect(() => {
      const before = reading;
      reading = this.form().reading();
      if (before === false && reading) {
        this.afterRender(() => { if (document.activeElement === document.body) this.editButton()?.nativeElement.focus(); });
      }
    });
    // A save that was refused shows the first field to look at, on whichever tab it is.
    effect(() => { if (this.form().validationError()) untracked(() => this.showFirstFault()); });
    effect(() => {
      const [first] = this.form().serverFieldErrors().keys();
      if (first) untracked(() => this.showField(first));
    });
    effect(onCleanup => {
      const tab = this.form().activeTab();
      untracked(() => { if (!this.opened().has(tab)) this.opened.update(all => new Set(all).add(tab)); });
      if (changesCounts(tab)) onCleanup(() => this.leftTabs.update(times => times + 1));
    });
    // Another record starts without the last one's message. A new one that is saved now stays the same record.
    let shown: string | null = null;
    effect(() => {
      const id = this.form().id();
      if (shown && id !== shown) untracked(() => this.outcome.set(null));
      shown = id;
    });
  }

  /** Says what came of an action. Its button may be gone with it: the keyboard goes on from the first one there is. */
  private tell(outcome: Outcome | null): void {
    this.outcome.set(outcome);
    if (!outcome) return;
    this.afterRender(() => {
      if (document.activeElement === document.body) this.host.nativeElement.querySelector<HTMLElement>('.page-actions button:not(:disabled)')?.focus();
    });
  }

  panelId(tab: string): string { return `${this.idPrefix()}-panel-${tab}`; }
  tabId(tab: string): string { return `${this.idPrefix()}-tab-${tab}`; }
  protected formId(): string { return `${this.idPrefix()}-form`; }

  /** Turns the values into fields and goes to one of them: the one asked for, or the first. */
  edit(field?: string): void {
    const form = this.form();
    form.edit();
    this.outcome.set(null);
    const tab = form.activeTab();
    if (isRecordTab(tab) && !changesWithRecord(tab)) form.selectTab(this.tabs()[0].id);
    this.showField(field ?? null);
  }

  /** "Cancel": back to reading, or from a new record back to the list. */
  protected leave(): void {
    if (this.form().isEdit()) void this.form().stopEditing();
    else this.form().cancel();
  }

  /** Save on this form's own submit only. A tab with a `<form>` of its own
   * (Activities' add form) bubbles its submit up to here; that must not also
   * save the host record. */
  submit(event: Event): void {
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    this.save();
  }

  protected saveByKey(event: Event): void {
    event.preventDefault();
    if (this.changeable() && !this.saveDisabled() && this.form().canSave()) this.save();
  }

  private save(): void {
    this.outcome.set(null);
    this.form().save();
    if (this.form().validationError()) this.showFirstFault();
  }

  /** An owner changed or an action ran. */
  protected readAgain(): void { this.form().readAgain(); }

  private showFirstFault(): void {
    this.afterRender(() => {
      const first = this.host.nativeElement.querySelector<HTMLElement>(
        '.xf-tab-panel :is(.xf-field[data-invalid], :is(input, select, textarea, button, [role=combobox]):is([aria-invalid="true"], .ng-invalid))');
      this.goTo(first?.matches('.xf-field') ? boxOf(first) : first);
    });
  }

  /** Goes to a field by its name, or to the first one that can be changed. */
  protected showField(name: string | null): void {
    this.afterRender(() => {
      const root = this.host.nativeElement;
      const named = JSON.stringify(name);
      const [box, field] = name ? [root.querySelector<HTMLElement>(`[id=${named}]`), root.querySelector(`[data-field=${named}]`)] : [];
      this.goTo(box ?? (field ? boxOf(field) : null)
        ?? root.querySelector<HTMLElement>('.xf-tab-panel:not([hidden]) :is(input, select, textarea):not(:disabled, [type=hidden], [readonly])'));
    });
  }

  private goTo(field: HTMLElement | null): void {
    const panel = field?.closest('.xf-tab-panel')?.id.slice(this.panelId('').length);
    if (!field || !panel) return;
    const fold = field.closest<HTMLDetailsElement>('details:not([open])');
    if (fold) fold.open = true;
    if (panel === this.form().activeTab()) field.focus();
    else {
      this.form().selectTab(panel);
      this.afterRender(() => field.focus());
    }
  }

  private afterRender(then: () => void): void {
    afterNextRender(then, { injector: this.injector });
  }
}

/** Where one types or chooses in a field: the box that is marked as wrong, or the first one. */
function boxOf(field: Element): HTMLElement | null {
  return field.querySelector<HTMLElement>('[aria-invalid="true"]')
    ?? field.querySelector<HTMLElement>(':is(input, select, textarea, [contenteditable="true"]):not(:disabled, [type=hidden])');
}

/** The host form, read lazily: it is bound after its parts exist. */
function pageOfBaseForm(): () => RecordPage {
  const host = inject(XrmBaseFormComponent);
  return () => host.form();
}

/** The host form's business-rule state, read lazily so every call tracks its signals. */
function fieldPolicyOfBaseForm(): XrmFieldPolicy {
  const host = inject(XrmBaseFormComponent);
  const lang = inject(LangService);
  return {
    lock:           name => host.form().fieldLock(name),
    ruleErrors:     name => host.form().ruleMessages(name),
    serverError:    name => host.form().serverFieldErrors().get(name) ?? null,
    requiredLocked: name => host.form().isRequiredLocked(name),
    value:          name => host.form().recordValue()[name],
    record:         () => host.form().recordValue(),
    allowedValues:  name => host.form().allowedValues().get(name) ?? null,
    clearedValue:   name => {
      const cleared = host.form().clearedValues();
      if (!cleared.has(name)) return null;
      const previous = cleared.get(name);
      return { previous: Array.isArray(previous) ? inRow(previous, lang) : String(previous ?? '') };
    },
    undoClear:      name => host.form().undoClear(name),
    reading:        () => host.form().reading(),
    edit:           name => host.edit(name),
  };
}
