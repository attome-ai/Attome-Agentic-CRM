import {
  computed, DestroyRef, Directive, effect, inject, Injector, input, OnInit, signal, untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, FormGroup, PristineChangeEvent, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import {
  Announcer, ApiError, CommandRegistry, CurrencyService, LangService, MetadataVersion, RulesEvaluatorService, VersionConflictState,
} from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { DeviceSecurityService, NativeService } from '@attome/base/native';
import { EMPTY, concat, firstValueFrom } from 'rxjs';
import { BusinessRuleClient, ChoiceOptions, EntitySchema, FieldSchema, pairOf } from '@attome/xrm';
import { fieldKindResolver, rulesTypesOf } from '@attome/xrm/core/entity/kit';
import {
  computeFieldPolicies, fieldErrorsFromApiError, isEmptyFieldValue, reconcileAllowed, ruleExpressions, writeWarnings,
  type FieldLockState, type FieldRuleMessage, type RuleWriteWarning,
} from '@attome/xrm/core/entity/kit';
import { featureOfTab, textKind, withGoldenTab, withoutConsent, withoutPairs, type XrmFormTabDef } from '@attome/xrm/core/entity/data';
import { DiscardQuestion, EntityRecordResponse, EntityService, type RecordPage, type SavedWithRecord } from '@attome/xrm/core/entity/data';
import { RecordChange, RecordChangeNotifier, entityFormRoute, entityListRoute } from '@attome/xrm/core/entity/data';
import { DuplicatesService, FeatureFlagsService } from '@attome/xrm/core/admin/data';
import { DuplicateNotice, duplicateWarningsOf } from '@attome/xrm/core/entity/data';
import { ConflictChoices } from '@attome/xrm/core/entity/kit';
import { fieldValidators, holdsCurrency, holdsTimeZone, timeZoneValidator } from '@attome/xrm/core/entity/shared';
import { actionAllowed } from '@attome/xrm/core/entity/kit';
import { RecordNames } from '@attome/xrm/core/shipped-names';

/** The section names the product's own forms use. */
const SECTION_KEYS: Readonly<Record<string, string>> = {
  Review: 'recordTools.section_review',
  Evaluation: 'recordTools.section_evaluation',
  'Knowledge items': 'recordTools.section_knowledge',
  General: 'xrmForm.sectionTabs.general',
  Details: 'xrmForm.sectionTabs.details',
  'Privilege Grants': 'xrmForm.sectionTabs.grants',
  'Record Access': 'xrmForm.sectionTabs.access',
  Assignments: 'xrmForm.sectionTabs.assignments',
  'Sign-in': 'xrmForm.sectionTabs.signIn',
  Notes: 'xrmForm.sectionTabs.notes',
  Identity: 'xrmForm.sectionTabs.identity',
  'Provider & Deployment': 'xrmForm.sectionTabs.provider',
  'Model Capabilities': 'xrmForm.sectionTabs.capabilities',
  Cost: 'xrmForm.sectionTabs.cost',
  'Lifecycle & Governance': 'xrmForm.sectionTabs.governance',
  Users: 'xrmForm.sectionTabs.users',
  Teams: 'xrmForm.sectionTabs.teams',
  Roles: 'xrmForm.sectionTabs.roles',
};

/** How long "Saved" stands beside the record's name: long enough to be read, short enough not to outlive the next edit. */
export const SAVED_CONFIRMATION_MS = 3000;

const EMPTY_LOCKS: ReadonlyMap<string, FieldLockState> = new Map();
const EMPTY_ALLOWED: ReadonlyMap<string, readonly string[]> = new Map();

/** Same fields with the same allowed values in the same order. */
function sameAllowed(
  a: ReadonlyMap<string, readonly string[]>, b: ReadonlyMap<string, readonly string[]>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [field, values] of a) {
    const other = b.get(field);
    if (!other || other.length !== values.length || other.some((v, i) => v !== values[i])) return false;
  }
  return true;
}
const NO_RULE_MESSAGES: readonly FieldRuleMessage[] = [];

/** Value equality for a reset decision: `undefined` equals `null`; lists and objects by content. */
function sameValue(a: unknown, b: unknown): boolean {
  const x = a === undefined ? null : a;
  const y = b === undefined ? null : b;
  if (x === y) return true;
  if (typeof x === 'object' && typeof y === 'object' && x !== null && y !== null) {
    return JSON.stringify(x) === JSON.stringify(y);
  }
  return false;
}

// AA14-T6: defined beside recordTabDefs in core/entity/data, which the record
// tabs' own entry reads; exported here as always.
export type { XrmFormTabDef } from '@attome/xrm/core/entity/data';

/**
 * The one abstract base every xrm form extends — the generic metadata-driven
 * dispatcher (`EntityFormComponent`) and every hand-written per-entity form
 * (user, role, workflow-definition, and the per-built-in-entity forms) alike.
 * Previously this logic was split three ways (a `FormBase` directive owning
 * only request-lifecycle state, an `EngineFormBase` extending it with
 * schema/form/save/cancel, and `EntityFormComponent` independently
 * reimplementing that same schema/form/save/cancel logic plus its own tab
 * handling) — merged here so there is exactly one implementation of each
 * concern: data fetching, field validation, save/cancel button state, and
 * tab navigation.
 *
 * Subclass pattern:
 *
 *   @Component({ template: `...` })
 *   export class UserFormComponent extends EngineFormBase {
 *     protected override defineTabs(): XrmFormTabDef[] { return [...]; }
 *   }
 *
 * `name`/`id` are passed by `EntityRouterComponent` (routed entity logicalname
 * and record id; `id` null = create mode). The base class handles schema
 * loading, record GET/POST/PATCH, save-conflict/reload, dirty tracking, and
 * keyboard tab navigation. Subclasses define the template — sections, field
 * groups, custom validation, which tabs exist.
 */
@Directive()
export abstract class EngineFormBase implements OnInit, RecordPage {
  protected readonly lang = inject(LangService);
  // ── Router inputs ─────────────────────────────────────────────────────────
  readonly name = input.required<string>();            // entity logicalname from router
  readonly id   = input<string | null>(null);           // record id (null = create mode)

  // ── Request lifecycle state ────────────────────────────────────────────────
  readonly loading = signal(true);
  readonly saving  = signal(false);
  readonly error   = signal<string | null>(null);

  /** True while the post-save confirmation tick is showing. */
  readonly justSaved = signal(false);
  private savedTimer: ReturnType<typeof setTimeout> | null = null;

  // ── Shared form state (signal-based so templates react) ────────────────────
  readonly schema = signal<EntitySchema | null>(null);
  readonly form   = signal<FormGroup>(new FormGroup({}));
  readonly isEdit = computed(() => !!this.id());

  /** Why the record could not be shown: it is gone, not this person's to see, or the server did not answer. */
  readonly loadFailure = signal<ApiError | null>(null);

  /**
   * Mirrors `form().dirty` as a signal. A `FormGroup`'s own `dirty` is a plain
   * property with no change notification, so a `computed()` reading it would
   * never recompute and the submit button's disabled state would never track
   * the user's edits — hence the explicit mirror, fed from `valueChanges`.
   */
  readonly dirty = signal(false);

  /** What is saved with the record and is no field of it: a quote's lines. */
  private readonly parts = signal<readonly SavedWithRecord[]>([]);
  /** Something on the page is not saved yet: a field, or a part of its own. */
  readonly unsaved = computed(() => this.dirty() || this.parts().some(part => part.changed()));

  /** Somebody pressed "Edit" on a saved record. */
  readonly editing = signal(false);

  /** A saved record nobody is changing, also one this person may only view. */
  readonly atRest = computed(() => this.isEdit() && !this.editing() && !this.unsaved());

  /**
   * A saved record opens to be read: its values stand as text until `edit()`
   * turns them into fields. A new record is always edited.
   */
  readonly reading = computed(() => this.atRest() && !this.viewOnly());

  /**
   * Update is disabled while a save is in flight and while there is nothing to
   * save. The pristine gate is edit-only: a create form is pristine until the
   * operator types, but an entity whose fields are all optional or
   * auto-generated is legitimately creatable from an untouched form, so
   * gating create the same way would make those records unreachable.
   */
  /** Q10-T11: and the schema says the caller may update (or create) this entity. */
  readonly canSave = computed(() => !this.saving() && (!this.isEdit() || this.unsaved()) && !this.viewOnly());

  /** Set when a save's field validation fails client-side (not the same as a server error banner). */
  readonly validationError = signal(false);
  /** Set on a 409 from a stale `row_version` — resolved via `reload()`, not a generic error banner. */
  readonly conflict  = signal(false);
  readonly reloading = signal(false);
  /**
   * A16-T3: what the last 409 said changed, while the conflict dialog is
   * open; `null` when the body named nothing or the dialog was closed.
   */
  readonly conflictDetails = signal<VersionConflictState | null>(null);
  /**
   * A16-T3: the attributes another user changed that the last save was
   * merged over (`merged_over`), for a short notice. Empty otherwise.
   */
  readonly mergedOver = signal<readonly string[]>([]);
  /**
   * A15-T4: the last save matched existing records under a duplicate rule —
   * refused (`block`, or `allow_with_reason` without a reason) or saved with
   * a warning. Shown by `xrm-duplicate-banner`.
   */
  readonly duplicateNotice = signal<DuplicateNotice | null>(null);

  // ── Business rules (D-789 section 5, D-791 rule 6) ───────────────────────
  /**
   * The caller's client-side business rules, delivered with the schema
   * (already filtered to this user's audience by the server). Lock and
   * field-attached error policies only; `set_value` policies and advanced
   * conditions are server-only.
   */
  readonly businessRules = computed<readonly BusinessRuleClient[]>(
    () => this.schema()?.business_rules ?? []);

  private readonly ruleFieldKinds = computed(() => fieldKindResolver(this.schema()?.fields ?? []));

  /**
   * The record as it would be saved: the loaded record overlaid with the
   * form's raw value (disabled controls included), refreshed on every
   * `valueChanges`. Conditions evaluate against this.
   */
  readonly recordValue = signal<Readonly<Record<string, unknown>>>({});

  /**
   * A11-T3: the expressions the rules' conditions hold, and each one's value
   * on the current record from the rules evaluator (the server's own,
   * compiled to WebAssembly). Filled after each change; a rule waiting for
   * an answer does not fire.
   */
  private readonly ruleExpressionList = computed(() => ruleExpressions(this.businessRules()), {
    equal: (a, b) => a.length === b.length && a.every((x, i) => x === b[i]),
  });
  readonly expressionResults = signal<ReadonlyMap<string, boolean>>(new Map());
  private expressionRun = 0;

  private readonly ruleOutcome = computed(() => computeFieldPolicies(
    this.businessRules(), this.recordValue(), this.ruleFieldKinds(), this.expressionResults()));

  /** This person may read the record but not change it, or not add one. */
  readonly viewOnly = computed(() => {
    const schema = this.schema();
    return !!schema && !actionAllowed(schema.allowed_actions, this.isEdit() ? 'update' : 'create');
  });

  /** Every amount says its currency, so beside one the currency needs no place of its own while the record is read. */
  private readonly currencySaid = computed(() => {
    const [values, fields] = [this.savedValues(), this.schema()?.fields ?? []];
    const code = values['currency'];
    return this.atRest() && !!code && fields.some(({ name, field_type }) =>
      field_type === 'currency' && !isEmptyFieldValue(values[name]) && (values[`${name}_currency`] ?? code) === code);
  });

  /**
   * Field to the lock on it for this user: a business rule's (`hidden` beats
   * `disabled`), or their own rights, or that the system fills it, or that the
   * record is only being read. A locked control is disabled, so a save never
   * sends it.
   */
  readonly fieldPolicies = computed<ReadonlyMap<string, FieldLockState>>(() => {
    const rules = this.businessRules().length ? this.ruleOutcome().locks : EMPTY_LOCKS;
    const whole = this.viewOnly() || this.reading();
    const fixed = (this.schema()?.fields ?? []).filter(field => whole || field.is_read_only);
    if (!fixed.length) return rules;
    const locks = new Map(rules);
    for (const { name } of fixed) {
      if (locks.get(name)?.effect !== 'hidden') locks.set(name, { effect: 'disabled', ruleName: null, whole });
    }
    if (this.currencySaid()) locks.set('currency', { effect: 'hidden', ruleName: null, whole });
    return locks;
  });

  /** Field to its field-attached `error` policies firing now (shown live, never blocking). */
  readonly fieldErrors = computed(() => this.ruleOutcome().errors);

  /** A6-T2: field to the values its `allowed_values` rules allow now. */
  readonly allowedValues = computed(
    () => this.businessRules().length ? this.ruleOutcome().allowed : EMPTY_ALLOWED,
    // Unchanged on a keystroke that changes no rule's outcome, so the effect
    // below (and the change-detection tick it schedules) does not re-run.
    { equal: sameAllowed });

  /** A6-T2: field to the value a rule just cleared from it, for undo. */
  readonly clearedValues = signal<ReadonlyMap<string, unknown>>(new Map());

  /** Field to the last save's refusal naming it (`field_locked*`, `rule_violation`). */
  readonly serverFieldErrors = signal<ReadonlyMap<string, string>>(new Map());

  /** D-791 rule 6: the `warning` policies the last successful save returned. */
  readonly saveWarnings = signal<readonly RuleWriteWarning[]>([]);

  /** Controls this base disabled for a lock (never one a subclass disabled itself). */
  private readonly policyLocked = new Set<string>();
  /** A create form's values as built: the "stored" value a locked control resets to. */
  private initialValues: Record<string, unknown> = {};

  // ── Tabs ──────────────────────────────────────────────────────────────────
  /** Override to declare this form's tabs; a single implicit "General" tab by default (no tab UI needed). */
  protected defineTabs(): XrmFormTabDef[] {
    return [{ id: 'general', label: 'General', icon: 'las la-list-alt' }];
  }
  readonly tabs = computed<XrmFormTabDef[]>(() => {
    const lang = this.formInjector.get(LangService);
    const translate = (key: string) => lang.translate(key);
    // The product's own section names come in the reader's language; any other stays as written.
    const named = this.defineTabs().map(tab => {
      const key = Object.hasOwn(SECTION_KEYS, tab.label) ? SECTION_KEYS[tab.label] : null;
      return key ? { ...tab, label: translate(key) } : tab;
    });
    const there = named.filter(({ id }) => {
      const feature = featureOfTab(this.entityLogicalName, id);
      return !feature || this.formInjector.get(FeatureFlagsService).isOn(feature);
    });
    return withGoldenTab(withoutConsent(there, this.schema()?.fields), this.schema()?.is_master === true, translate);
  });
  readonly activeTab = signal('general');

  // ── Services ──────────────────────────────────────────────────────────────
  protected readonly svc    = inject(EntityService);
  protected readonly fb     = inject(FormBuilder);
  protected readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly recordChanges = inject(RecordChangeNotifier);
  /** B22-T3: saves and errors are read out to a screen reader. */
  private readonly announcer = inject(Announcer);
  /** Resolves the dialog and language services only when Duplicate needs them. */
  private readonly formInjector = inject(Injector);

  // `protected`, not `private`: a subclass that calls a bespoke, non-generic
  // write endpoint of its own (e.g. `DashboardEditorComponent`'s lifecycle
  // transitions) still needs the row_version the base class's own GET/save
  // cycle already tracks, rather than re-fetching it or — worse — omitting
  // it and letting a required-field deserialization error be the first sign
  // (found while wiring `DashboardEditorComponent` through `DashboardService`,
  // R-10).
  protected get record(): EntityRecordResponse | null { return this.stored(); }
  protected set record(record: EntityRecordResponse | null) { this.stored.set(record); }
  private readonly stored = signal<EntityRecordResponse | null>(null);

  /** The record as it was loaded or last saved. What heads its page follows this, not what is being typed. */
  readonly savedValues = computed<Readonly<Record<string, unknown>>>(() => this.stored()?.data ?? {});
  /** What the record is called, or an empty text when nothing names it. */
  readonly title = computed(() => this.titleOf(this.savedValues()));
  /** Override when something other than the record type's main field names the record. */
  protected titleOf(values: Readonly<Record<string, unknown>>): string {
    const name = values[this.schema()?.primary_name_attribute ?? 'name'];
    return typeof name === 'string' ? name.trim() : '';
  }

  constructor() {
    // The save-confirmation timer outlives a form the operator navigates away
    // from mid-confirmation; without this it would fire against a destroyed
    // component.
    this.destroyRef.onDestroy(() => this.clearSavedTimer());
    // Y8-T8: a newer metadata version while the form is open.
    this.formInjector.get(MetadataVersion).changes
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.modelChanged.set(true));
    // B10-T1: this record's actions come first in the command palette while
    // the form is open.
    this.destroyRef.onDestroy(this.formInjector.get(CommandRegistry).register(
      { id: 'record.edit', labelKey: 'xrmForm.cmdEdit', icon: 'las la-pen', context: true, run: () => this.edit() },
      { id: 'record.save', labelKey: 'xrmForm.cmdSave', icon: 'las la-save', context: true, run: () => this.save() },
      { id: 'record.duplicate', labelKey: 'xrmForm.cmdDuplicate', icon: 'las la-copy', context: true,
        run: () => void this.duplicate() },
      { id: 'record.reload', labelKey: 'xrmForm.cmdReload', icon: 'las la-sync', context: true, run: () => void this.reloadIfWanted() },
    ));
    // Reset to the first tab whenever the routed entity changes, so a
    // persisted instance switching straight from one entity's form to
    // another's (the generic dispatcher's `NgComponentOutlet` reuse case)
    // never leaves a tab selected that the new entity doesn't have.
    effect(() => {
      this.name();
      untracked(() => this.activeTab.set(this.tabs()[0]?.id ?? 'general'));
    });
    effect(() => {
      const ofFeatures = this.defineTabs().some(({ id }) => featureOfTab(this.entityLogicalName, id));
      if (ofFeatures) untracked(() => this.formInjector.get(FeatureFlagsService).ensureLoaded());
    });
    // Another record opens to be read, whatever was done with the one before.
    effect(() => {
      this.id();
      untracked(() => this.editing.set(false));
    });
    this.recordChanges.changes
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(change => this.onServerRecordChange(change));
    // D-789 section 5: apply the business-rule locks live. A locked control
    // is disabled (so `fg.value`, and therefore a save, never carries it) and
    // reset to its stored value; an unlocked one is re-enabled.
    effect(() => {
      const locks = this.fieldPolicies();
      const fg = this.form();
      untracked(() => this.applyFieldLocks(fg, locks));
    });
    // A6-T2: once the person changes something (or on a new record), a
    // value the rules no longer allow is cleared (with undo), and an empty
    // field with one allowed value is filled. A loaded record is left as
    // stored until then; the server refuses a value that does not fit.
    effect(() => {
      const allowed = this.allowedValues();
      const fg = this.form();
      untracked(() => this.applyAllowedValues(fg, allowed));
    });
    // A11-T3: the rules' expressions, answered again on every change. The
    // record is read only when a rule has an expression, so a form without
    // one schedules nothing as values change.
    effect(() => {
      if (!this.ruleExpressionList().length) {
        untracked(() => { if (this.expressionResults().size) this.expressionResults.set(new Map()); });
        return;
      }
      const record = this.recordValue();
      untracked(() => void this.evaluateRuleExpressions(record));
    });
  }

  /** A new record about money starts in the company's own currency; a default its type sets counts more. */
  private startInOwnCurrency(fg: FormGroup): void {
    const control = holdsCurrency(this.schemaField('currency')) ? fg.get('currency') : null;
    if (!control) return;
    const currencies = this.formInjector.get(CurrencyService);
    const waiting = effect(() => {
      if (!currencies.known()) return;
      waiting.destroy();
      untracked(() => { if (control.pristine && !control.value) control.setValue(currencies.baseCurrency()); });
    }, { injector: this.formInjector });
  }

  private applyAllowedValues(fg: FormGroup, allowed: ReadonlyMap<string, readonly string[]>): void {
    if (!fg.dirty && this.id()) return;
    for (const [field, values] of allowed) {
      const ctrl = fg.get(field);
      if (!ctrl || ctrl.disabled) continue;
      const action = reconcileAllowed(ctrl.value, values);
      if (action.kind === 'clear') {
        const previous: unknown = ctrl.value;
        ctrl.setValue(Array.isArray(previous) ? [] : null);
        ctrl.markAsDirty();
        this.clearedValues.update(m => new Map(m).set(field, previous));
      } else if (action.kind === 'fill') {
        ctrl.setValue(action.value);
        // A new record nobody has touched starts with it: leaving it loses nothing.
        if (fg.dirty) ctrl.markAsDirty();
      }
    }
  }

  /** A6-T2: puts back the value a rule cleared from `field`. */
  undoClear(field: string): void {
    const cleared = this.clearedValues();
    if (!cleared.has(field)) return;
    const previous = cleared.get(field);
    const next = new Map(cleared);
    next.delete(field);
    this.clearedValues.set(next);
    const ctrl = this.form().get(field);
    if (ctrl) {
      ctrl.setValue(previous);
      ctrl.markAsDirty();
    }
  }

  /**
   * U18 — a widget in this form changed the record on the server outside the
   * form's own save (a file version restore). Re-GET it so the next save
   * carries the new `row_version` instead of 409-ing, and show the server's
   * value for exactly the changed fields. The operator's other unsaved edits
   * are left alone and the form's dirty state is not touched.
   */
  private onServerRecordChange(change: RecordChange): void {
    const id = this.id();
    if (!id || change.recordId !== id || change.entityName !== this.entityLogicalName) return;
    this.svc.get(this.entityLogicalName, id).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: raw => {
        const r = this.forForm(raw);
        if (this.id() !== id) return;
        this.record = r;
        this.loadedVersion.set(r.row_version);
        const fg = this.form();
        for (const field of change.fields) {
          const ctrl = fg.get(field);
          if (ctrl && Object.prototype.hasOwnProperty.call(r.data, field)) {
            ctrl.setValue(r.data[field], { emitEvent: true });
            ctrl.markAsPristine();
          }
        }
        this.dirty.set(fg.dirty);
      },
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  /**
   * The entity this form edits. Defaults to the routed `name` input —
   * correct for every hand-written per-entity form (each is only ever
   * registered against, and therefore only ever routed for, its own
   * logicalname) and for the generic dispatcher (whose "entity" genuinely is
   * whatever the route says). Override only if a form legitimately needs to
   * edit a different entity than the one it was routed for.
   */
  protected get entityLogicalName(): string {
    return this.name();
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  ngOnInit(): void {
    this.followLanguage();
    this.load();
  }

  /** Asks for the record type and the record again after either could not be loaded. */
  retry(): void {
    this.loading.set(true);
    this.load();
  }

  private load(): void {
    this.loadFailure.set(null);
    this.svc.getSchema(this.entityLogicalName).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: schema => {
        this.schema.set(schema);
        this.applyPrivacyScreen(schema);
        this.onSchemaLoaded(schema);
        const fg = this.buildFormGroup(schema);
        this.policyLocked.clear();
        this.initialValues = { ...(fg.getRawValue() as Record<string, unknown>) };
        this.form.set(fg);
        this.syncRecordValue(fg);
        this.trackDirtyState(fg);
        if (this.id()) this.loadRecord();
        else {
          this.loading.set(false);
          this.applyDefaults(fg);
        }
      },
      error: (e: ApiError) => this.failLoad(e),
    });
  }

  private failLoad(e: ApiError): void {
    this.loadFailure.set(e);
    this.loading.set(false);
  }

  /** The field labels come in one language, so a language chosen while the form
   * is open (or applied just after it opened) fetches them again. What the
   * person typed stays: only the labels are replaced. */
  private followLanguage(): void {
    const lang = this.formInjector.get(LangService);
    let shown = lang.current();
    effect(onCleanup => {
      const wanted = lang.current();
      if (wanted === shown) return;
      shown = wanted;
      const sub = untracked(() => this.svc.getSchema(this.entityLogicalName)
        .subscribe({ next: schema => this.schema.set(schema), error: () => undefined }));
      onCleanup(() => sub.unsubscribe());
    }, { injector: this.formInjector });
  }

  /** Y8-T8: the entity's design changed on the server while this form was open. */
  readonly modelChanged = signal(false);

  /** A16-T4: the `row_version` this form loaded or last saved. */
  readonly loadedVersion = signal<number | null>(null);

  /** B7-T3: whether a copy is being made. */
  readonly duplicating = signal(false);

  /** AC5-T5: whether the record is being deleted. */
  readonly deleting = signal(false);

  /** AC5-T5: an open record the caller may delete (the schema's `allowed_actions`). */
  readonly canDelete = computed(() =>
    this.isEdit() && !!this.id() && actionAllowed(this.schema()?.allowed_actions, 'delete'));

  /**
   * AC5-T5: deletes this record into the recycle bin (restorable from
   * there), the list's delete with the same checks: what still points at it
   * stops the delete, what goes with it is named, and a reason is asked when
   * the entity requires one. Then back to the list. The only delete a phone
   * has, since its list has no selection.
   */
  async remove(): Promise<void> {
    const id = this.id();
    if (!id || this.deleting()) return;
    const lang = this.formInjector.get(LangService);
    const dialogs = this.formInjector.get(DialogService);
    const impact = await firstValueFrom(this.svc.deleteImpact(this.entityLogicalName, [id])).catch(() => null);
    const named = (rows: { entity: string; count: number }[]) => this.formInjector.get(RecordNames).countedTypes(rows);
    if (impact?.blocked_by.length) {
      dialogs.error({
        title: lang.translate('recordList.failed'),
        message: lang.translate('xrmForm.deleteBlocked', { details: await named(impact.blocked_by) }),
      });
      return;
    }
    const question = [
      lang.translate('xrmForm.deleteConfirm'),
      !impact ? lang.translate('recordList.delete.unchecked')
        : impact.cascades.length ? lang.translate('recordList.delete.cascades', { details: await named(impact.cascades) }) : '',
    ].filter(Boolean).join(' ');
    let reason: string | undefined;
    if (impact?.reason_required) {
      const given = await dialogs.prompt({
        title: lang.translate('xrmForm.delete'),
        message: question,
        label: lang.translate('recordList.delete.reason'),
        confirmText: lang.translate('recordList.delete.go'),
        validator: value => value.trim() ? null : lang.translate('recordList.delete.reasonNeeded'),
      });
      if (given === null || !given.trim()) return;
      reason = given.trim();
    } else {
      const confirmed = await dialogs.confirm({
        title: lang.translate('xrmForm.deleteAsk'),
        message: question,
        variant: 'danger',
        confirmText: lang.translate('recordList.delete.go'),
      });
      if (!confirmed) return;
    }
    this.deleting.set(true);
    this.svc.delete(this.entityLogicalName, id, { reason }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.deleting.set(false);
        this.dirty.set(false);
        this.announcer.announce(lang.translate('xrmForm.deleted'));
        void this.router.navigate(entityListRoute(this.entityLogicalName));
      },
      error: (err: ApiError) => {
        this.deleting.set(false);
        dialogs.error({ title: lang.translate('recordList.failed'), message: this.lang.errorText(err) });
      },
    });
  }

  /**
   * B7-T3: copies this record and opens the copy. When it has child records,
   * asks once whether to copy them too.
   */
  async duplicate(): Promise<void> {
    const id = this.id();
    if (!id || this.duplicating()) return;
    this.duplicating.set(true);
    let children: { entity: string; field: string }[] = [];
    if (typeof this.svc.childRecords === 'function') {
      const found = await firstValueFrom(this.svc.childRecords(this.entityLogicalName, id))
        .then(page => page.items)
        .catch(() => []);
      if (found.length) {
        const lang = this.formInjector.get(LangService);
        const copyThem = await this.formInjector.get(DialogService).confirm({
          message: lang.translate('xrmForm.duplicateWithChildren', {
            details: await this.formInjector.get(RecordNames).countedTypes(found),
          }),
          confirmText: lang.translate('xrmForm.duplicateCopyChildren'),
          cancelText: lang.translate('xrmForm.duplicateRecordOnly'),
        });
        if (copyThem) children = found.map(c => ({ entity: c.entity, field: c.field }));
      }
    }
    this.svc.clone(this.entityLogicalName, id, children).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: copy => {
        this.duplicating.set(false);
        if (copy.id) {
          void this.router.navigate(entityFormRoute(this.entityLogicalName), { queryParams: { id: copy.id } });
        }
      },
      error: (e: ApiError) => {
        this.duplicating.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }

  /**
   * A28-T2: a new record starts with its attributes' defaults
   * (`GET /api/v1/{entity}/new`), filling only controls still empty. A host
   * whose entity service cannot answer (a form test's stub) keeps the blanks.
   */
  private applyDefaults(fg: FormGroup): void {
    const start = () => {
      this.startInOwnCurrency(fg);
      this.onStarted();
    };
    if (typeof this.svc.newDefaults !== 'function') { start(); return; }
    this.svc.newDefaults(this.entityLogicalName).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: values => {
        for (const [field, value] of Object.entries(values)) {
          const control = fg.get(field);
          if (control && isEmptyFieldValue(control.value)) control.setValue(value);
        }
        start();
      },
      error: start,
    });
  }

  /**
   * The named fields of the record type, in this order. One it does not have
   * (its app is not installed) is left out, and so is the type of a record
   * that the box beside it finds.
   */
  fieldsIn(names: readonly string[]): FieldSchema[] {
    const all = this.schema()?.fields ?? [];
    return withoutPairs(names.map(name => all.find(f => f.name === name)).filter(f => !!f));
  }

  /** A form laid out from metadata says itself where every field goes. */
  protected readonly placesEveryField: boolean = false;
  /** Fields added on this deployment. A form in code cannot name them, so its page shows them after the form's own. */
  readonly addedFields = computed<readonly FieldSchema[]>(() =>
    this.placesEveryField ? [] : (this.schema()?.fields ?? []).filter(field => field.is_custom));

  /** Hook — override to react when schema arrives (e.g. add cross-field validators). */
  protected onSchemaLoaded(_schema: EntitySchema): void {}

  /**
   * B17-T5: in the phone app, a record with any sensitive field hides from
   * screenshots and the app switcher while its form is open, and shows
   * again when the form closes. The device service is resolved only inside
   * the shell, so a browser (and a spec) never needs it.
   */
  private applyPrivacyScreen(schema: EntitySchema): void {
    if (!this.formInjector.get(NativeService).isNative()) return;
    const security = this.formInjector.get(DeviceSecurityService);
    void security.privacyFor(schema.fields);
    this.destroyRef.onDestroy(() => void security.privacy(false));
  }

  /**
   * Hook — called with the server's copy of the record every time the base
   * class receives one: the initial GET, a `reload()`, and a successful save.
   * `record` itself is a plain field (no change notification), so a subclass
   * that renders server-computed values — the ticket form's SLA badge reads
   * `resolution_due_at`/`sla_breached`, which the operator never edits —
   * mirrors what it needs into a signal here.
   */
  protected onRecordLoaded(_record: EntityRecordResponse): void {}

  /** Hook: a new record has the values its type starts it with. */
  protected onStarted(): void {}

  /**
   * Fills in what was worked out from the values on the form (`sent`): never
   * over something typed since then, and never into a locked field. It is a
   * change to be saved, or, `quietly`, what a new record starts with.
   */
  protected fillIn(values: Readonly<Record<string, unknown>>, sent: Readonly<Record<string, unknown>>, quietly = false): void {
    const fg = this.form();
    for (const [name, value] of Object.entries(values)) {
      const control = fg.contains(name) ? fg.get(name) : null;
      if (!control || sameValue(control.value, value) || !sameValue(control.value, sent[name])) continue;
      control.setValue(value);
      if (!quietly) control.markAsDirty();
    }
  }

  /**
   * Builds a FormGroup from schema fields. Override to customise validators
   * or add synthetic controls.
   */
  protected buildFormGroup(schema: EntitySchema): FormGroup {
    const controls: Record<string, unknown[]> = {};
    for (const f of schema.fields) {
      let def: unknown = null;
      if (f.name === 'is_active') {
        // The platform's soft-delete flag, registered as an ordinary attribute
        // on some entities. A new record is live by definition, so `null` —
        // which renders the switch off — would show the opposite of what the
        // create actually produces. The backend no longer accepts the column
        // from an insert body at all, so this is purely about the control
        // matching the resulting record; in edit mode `patchValue` overwrites
        // it with the record's own value.
        def = true;
      } else if (f.field_type === 'choice') {
        const opts = f.options as ChoiceOptions | null;
        if (opts?.multi) def = [];
      }
      // A related grid opens a create form with its locked parent lookup in
      // the query string. Only schema-known fields are considered, and edit
      // forms ignore these defaults completely (loadRecord's patchValue below
      // overwrites them).
      if (!this.id()) {
        const supplied = this.router.parseUrl(this.router.url).queryParamMap.get(f.name);
        if (supplied !== null) def = supplied;
      }
      // U9 (D-604): a formula is computed by the server on every write and a
      // written value is refused (422). A disabled control keeps its loaded
      // value for display but is left out of `FormGroup.value`, so it is
      // never sent.
      // A10-T1: likewise a rollup, computed from related records.
      if (f.field_type === 'formula' || f.field_type === 'rollup') {
        controls[f.name] = [{ value: def, disabled: true }];
        continue;
      }
      // A3-T7: the server's own checks (required, pattern, format, range),
      // shown under the field as the person types.
      // An address must be one, and a time zone one the browser knows, also when nobody set a format.
      const checks = fieldValidators(f);
      if (f.field_type === 'text' && textKind(f) === 'email') checks.push(Validators.email);
      if (holdsTimeZone(f)) checks.push(timeZoneValidator);
      controls[f.name] = [def, checks];
    }
    return this.fb.group(controls);
  }

  /**
   * Keeps `dirty` in step with the form and drops the "Saved" tick the moment
   * there are unsaved changes again. `valueChanges` covers every user edit;
   * programmatic writes (`patchValue` on load and after a save) also emit, but
   * leave `fg.dirty` false, so reading the flag rather than assuming "changed
   * means dirty" is what makes a freshly-loaded record read as pristine. A
   * control that sets its value first and says "changed" after it is heard by
   * the event of its own.
   */
  private trackDirtyState(fg: FormGroup): void {
    const note = () => {
      this.dirty.set(fg.dirty);
      if (fg.dirty) this.clearSaved();
    };
    this.dirty.set(fg.dirty);
    fg.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.syncRecordValue(fg);
      note();
      if (fg.valid) this.validationError.set(false);
    });
    fg.events.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(event => { if (event instanceof PristineChangeEvent) note(); });
  }

  /** Refreshes `recordValue` from the loaded record and the form's raw value. */
  private syncRecordValue(fg: FormGroup = this.form()): void {
    const stored = (this.record?.data ?? {}) as Record<string, unknown>;
    this.recordValue.set({ ...stored, ...(fg.getRawValue() as Record<string, unknown>) });
  }

  /** The value a locked control holds: the record's stored value (edit) or the built default (create). */
  private storedValue(name: string): unknown {
    if (this.record) {
      const data = this.record.data as Record<string, unknown>;
      return Object.prototype.hasOwnProperty.call(data, name) ? data[name] : null;
    }
    return this.initialValues[name] ?? null;
  }

  private applyFieldLocks(fg: FormGroup, locks: ReadonlyMap<string, FieldLockState>): void {
    let reset = false;
    for (const name of locks.keys()) {
      const ctrl = fg.get(name);
      if (!ctrl) continue;
      const stored = this.storedValue(name);
      if (!sameValue(ctrl.value, stored)) {
        ctrl.setValue(stored, { emitEvent: false });
        reset = true;
      }
      if (ctrl.enabled) {
        ctrl.disable({ emitEvent: false });
        this.policyLocked.add(name);
      }
    }
    for (const name of [...this.policyLocked]) {
      if (locks.has(name)) continue;
      this.policyLocked.delete(name);
      const ctrl = fg.get(name);
      // A formula or rollup stays disabled whatever the rules say (U9, D-604; A10-T1).
      const isComputed = ['formula', 'rollup'].includes(this.schemaField(name)?.field_type ?? '');
      if (ctrl && !isComputed) ctrl.enable({ emitEvent: false });
    }
    if (reset) this.syncRecordValue(fg);
  }

  private schemaField(name: string): FieldSchema | undefined {
    return this.schema()?.fields.find(f => f.name === name);
  }

  /**
   * The record as the form controls take it. The API can return a `date`
   * field as a full timestamp (`2026-10-17T00:00:00+00:00`), which an
   * `<input type="date">` cannot show (the box stays empty), so a date is cut
   * to `yyyy-mm-dd`. The form keeps this copy as `record`, so a save compares
   * like with like and does not send an untouched date as changed.
   */
  private forForm(r: EntityRecordResponse): EntityRecordResponse {
    const data = { ...(r.data as Record<string, unknown>) };
    for (const f of this.schema()?.fields ?? []) {
      const v = data[f.name];
      if (f.field_type === 'date' && typeof v === 'string' && v.length > 10) data[f.name] = v.slice(0, 10);
    }
    return { ...r, data } as EntityRecordResponse;
  }

  private loadRecord(): void {
    this.svc.get(this.entityLogicalName, this.id()!).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: raw => {
        const r = this.forForm(raw);
        this.record = r;
        this.loadedVersion.set(r.row_version);
        this.form().patchValue(r.data);
        this.onRecordLoaded(r);
        this.loading.set(false);
      },
      error: (e: ApiError) => this.failLoad(e),
    });
  }

  /** Reads the record again for a change nobody on this page made, unless somebody is changing it here. */
  refresh(): void {
    if (this.atRest() && !this.saving() && !this.reloading()) this.readAgain();
  }

  saveWith(part: SavedWithRecord): () => void {
    this.parts.update(parts => [...parts, part]);
    return () => this.parts.update(parts => parts.filter(one => one !== part));
  }

  /**
   * The record as it is stored now, without what was typed here: the way out
   * of a version conflict, for the person to choose. `save()` itself leaves
   * everything on the screen as it is when somebody else was faster.
   */
  reload(): void { this.readAgain(false); }

  /** The same from the command palette, where nothing says what is lost: it asks first. */
  private async reloadIfWanted(): Promise<void> {
    if (!this.unsaved() || await this.formInjector.get(DiscardQuestion).ask()) this.reload();
  }

  /** Reads the record again after something was done to it. What somebody is typing stays, also what they began meanwhile. */
  readAgain(keepTyped = true): void {
    const id = this.id();
    if (!id) return;
    this.reloading.set(true);
    this.svc.get(this.entityLogicalName, id).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: raw => {
        this.reloading.set(false);
        if (this.id() !== id) return;
        const r = this.forForm(raw);
        this.record = r;
        this.loadedVersion.set(r.row_version);
        if (!keepTyped) this.discardChanges();
        const fg = this.form();
        fg.patchValue(Object.fromEntries(Object.entries(r.data).filter(([name]) => !fg.get(name)?.dirty)));
        this.onRecordLoaded(r);
        this.conflict.set(false);
        this.conflictDetails.set(null);
      },
      error: (e: ApiError) => {
        this.reloading.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }

  // ── Save-lifecycle helpers ───────────────────────────────────────────────
  protected beginSave(): void {
    this.saving.set(true);
    this.error.set(null);
    this.serverFieldErrors.set(new Map());
    this.clearedValues.set(new Map());
    this.saveWarnings.set([]);
    this.duplicateNotice.set(null);
    this.mergedOver.set([]);
  }

  protected completeSave(): void {
    this.saving.set(false);
  }

  /** Shows "Saved" for a moment. */
  protected confirmSaved(): void {
    this.clearSavedTimer();
    this.justSaved.set(true);
    this.savedTimer = setTimeout(() => {
      this.savedTimer = null;
      this.justSaved.set(false);
    }, SAVED_CONFIRMATION_MS);
  }

  /**
   * Drops the tick immediately — the record has been edited again, or another
   * save has started, so the confirmation no longer describes the form.
   */
  protected clearSaved(): void {
    this.clearSavedTimer();
    this.justSaved.set(false);
  }

  private clearSavedTimer(): void {
    if (this.savedTimer !== null) {
      clearTimeout(this.savedTimer);
      this.savedTimer = null;
    }
  }

  // ── Actions ───────────────────────────────────────────────────────────────

  /** Whether leaving now would lose something that was typed. */
  hasUnsavedChanges(): boolean {
    return this.unsaved() && !this.viewOnly() && !this.takingAddress;
  }
  /** The page is moving to the address of the record it has just made: nobody leaves it. */
  private takingAddress = false;

  /** The fields as the last save sent them. */
  private sent: Readonly<Record<string, unknown>> = {};

  /** Whoever goes on with the record once it is saved. */
  private whenSaved: ((id: string | null) => void) | null = null;

  /**
   * Saves what is typed for something that is done with the stored record
   * next. Answers with its id, or null when it could not be saved, which the
   * page then says itself.
   */
  saveFirst(): Promise<string | null> {
    const id = this.id();
    if (id && !this.unsaved()) {
      this.editing.set(false);
      return Promise.resolve(id);
    }
    // A save that is on its way does not hold what was typed since: that is stored after it.
    const behind = this.saving();
    return new Promise<string | null>(resolve => {
      this.goOn(null);
      this.whenSaved = resolve;
      this.save();
    }).then(saved => (saved && behind ? this.saveFirst() : saved));
  }

  /** The save that `saveFirst` waits for is over: the record's id, or null when it was refused. */
  protected goOn(id: string | null): void {
    const next = this.whenSaved;
    this.whenSaved = null;
    next?.(id);
  }

  /** Turns the values of a saved record into fields, at once: whoever calls this may set one next. */
  edit(): void {
    if (this.viewOnly()) return;
    this.editing.set(true);
    this.applyFieldLocks(this.form(), this.fieldPolicies());
  }

  /** Sets one field for the person (the next stage, say) and saves it, unless they are changing more. */
  change(field: string, value: unknown): void {
    if (!this.form().get(field) || this.viewOnly()) return;
    const alone = !this.unsaved();
    this.edit();
    const control = this.form().get(field)!;
    control.setValue(value);
    control.markAsDirty();
    this.dirty.set(true);
    if (alone && this.isEdit()) this.save();
  }

  /** Back to reading. What was typed since the last save is lost, so it asks first. */
  async stopEditing(): Promise<void> {
    if (this.unsaved() && !await this.formInjector.get(DiscardQuestion).ask()) return;
    this.discardChanges();
    this.editing.set(false);
  }

  /** Puts every field back to what is stored and drops what the last save attempt said. */
  private discardChanges(): void {
    for (const part of this.parts()) part.undo();
    const fg = this.form();
    for (const [name, control] of Object.entries(fg.controls)) {
      // A box can hold a text that is no value ("10x"), while its field still has the stored one.
      if (control.dirty || !sameValue(control.value, this.storedValue(name))) control.setValue(this.storedValue(name), { emitEvent: false });
    }
    fg.markAsPristine();
    fg.markAsUntouched();
    this.syncRecordValue(fg);
    this.dirty.set(false);
    this.validationError.set(false);
    this.error.set(null);
    this.serverFieldErrors.set(new Map());
    this.clearedValues.set(new Map());
  }

  /** A15-T4: saves again with the reason an `allow_with_reason` rule asks for. */
  saveWithDuplicateReason(reason: string): void {
    const trimmed = reason.trim();
    if (trimmed) this.save(trimmed);
  }

  /**
   * A16-T3: the conflict dialog's answer. Keeps every value on screen, takes
   * the newer row version, and saves again: an attribute marked "theirs" is
   * left out so the server keeps their value (shown once the save answers),
   * one marked "mine" is sent as typed.
   */
  resolveConflict(choices: ConflictChoices): void {
    const details = this.conflictDetails();
    if (!details || !this.record) return;
    this.record = { ...this.record, row_version: details.currentVersion };
    this.conflictDetails.set(null);
    const theirs = Object.keys(choices).filter(name => choices[name] === 'theirs');
    this.save(undefined, theirs);
  }

  /** A16-T3: closes the conflict dialog; the typed values stay as they are. */
  dismissConflict(): void {
    this.conflictDetails.set(null);
  }

  /**
   * A16-T3: the attributes an update sends: those whose value differs from
   * the record as loaded, so an automatic merge (`If-Match-Merge`) only
   * conflicts on what this person changed. All of them when nothing differs,
   * as before. A record's id goes with its type: the server takes them only
   * together.
   */
  private changedValues(data: Record<string, unknown>, leaveOut: readonly string[]): Record<string, unknown> {
    const stored = (this.record?.data ?? {}) as Record<string, unknown>;
    const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    const changed: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(data)) {
      if (leaveOut.includes(name)) continue;
      if (!same(value, stored[name])) changed[name] = value;
    }
    for (const field of this.schema()?.fields ?? []) {
      const pair = pairOf(field);
      if (pair && (field.name in changed || pair in changed)) {
        for (const each of [field.name, pair]) changed[each] = data[each] ?? stored[each] ?? null;
      }
    }
    if (Object.keys(changed).length) return changed;
    const all = { ...data };
    for (const name of leaveOut) delete all[name];
    return all;
  }

  save(duplicateReason?: string, takeTheirs: readonly string[] = []): void {
    const fg = this.form();
    // The save that is on its way tells whoever waits what came of it.
    if (this.saving()) return;
    if (!this.canSave()) { this.goOn(null); return; }
    // Every part says what is wrong with it, so that all of it shows at once.
    const wrong = this.parts().filter(part => !part.fits());
    if (fg.invalid || wrong.length) {
      fg.markAllAsTouched();
      this.validationError.set(true);
      this.announcer.announce(this.formInjector.get(LangService).translate('errors.validation'), 'assertive');
      this.goOn(null);
      return;
    }
    this.validationError.set(false);
    this.beginSave();
    this.conflict.set(false);
    this.clearSaved();

    const data = fg.value as Record<string, unknown>;
    this.sent = data;
    // A record that was new a moment ago is stored before the page has its address: it is not made twice.
    const id = this.id() ?? this.record?.id ?? null;
    // Only a part of its own changed: the record is stored as it is.
    if (id && this.record && !this.dirty() && !duplicateReason && !takeTheirs.length) {
      this.saveParts(this.record);
      return;
    }
    let req$;
    if (id) {
      // A16-T3: every update may merge over attributes it does not send.
      const options = duplicateReason
        ? { duplicateReason, mergeAttributes: true }
        : { mergeAttributes: true };
      req$ = this.svc.update(
        this.entityLogicalName, id, this.changedValues(data, takeTheirs), this.record?.row_version, options);
    } else {
      req$ = duplicateReason
        ? this.svc.create(this.entityLogicalName, data, { duplicateReason })
        : this.svc.create(this.entityLogicalName, data);
    }

    req$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: raw => {
        const r = this.forForm(raw);
        // `r` carries the row_version the server just assigned. Keeping it is
        // what lets an update stay on the page: the next save sends the
        // current version instead of the one this form loaded with, which
        // would otherwise conflict on the second consecutive save.
        this.record = r;
        this.loadedVersion.set(r.row_version);
        // A16-T3: what the other writer changed (left to them, or merged
        // over) now shows their value, so the next save does not send the
        // old one back over it.
        const theirs = [...takeTheirs, ...(r.merged_over ?? [])];
        if (theirs.length) {
          const stored = r.data as Record<string, unknown>;
          this.form().patchValue(Object.fromEntries(theirs.map(name => [name, stored[name]])));
        }
        this.mergedOver.set(r.merged_over ?? []);
        // D-791 rule 6: warnings never block; the save went through.
        this.saveWarnings.set(writeWarnings(r));
        this.duplicateNotice.set(duplicateWarningsOf(r));
        if (!id) this.recordChanges.tellCreated(this.entityLogicalName, r.id);
        this.onRecordLoaded(r);
        this.saveParts(r);
      },
      error: (e: ApiError) => {
        this.completeSave();
        this.goOn(null);
        // Preserve the user's in-progress edits — never overwrite the form on
        // a version conflict; the operator chooses when to discard them via
        // `reload()`.
        if (e.kind === 'version_conflict') {
          this.conflict.set(true);
          this.announcer.announce(this.lang.errorText(e), 'assertive');
          // A16-T3: the dialog lists what changed when the server said so.
          const details = e.versionConflict;
          this.conflictDetails.set(details && details.changedAttributes.length ? details : null);
        }
        else if (e.duplicates) this.onDuplicateRefusal(data, e.duplicates);
        else {
          this.error.set(this.lang.errorText(e));
          this.announcer.announce(this.lang.errorText(e), 'assertive');
          // D-789 sections 3.4/3.5: a `field_locked*` or field-attached
          // `rule_violation` refusal is also shown under its field (it covers
          // a rule that changed after the form loaded).
          // A3-T7: every failing field of a 422 under its field, in the
          // user's language where the code is known.
          this.serverFieldErrors.set(fieldErrorsFromApiError(e, (code, message) => {
            const key = `xrmForm.fieldError.${code}`;
            const text = this.formInjector.get(LangService).translate(key);
            return text === key ? message : text;
          }));
        }
      },
    });
  }

  /**
   * The record is stored; what is saved with it follows, and only then is it
   * all saved. When a part is refused the record itself stays stored (a new
   * one has its address), and the page stays open for the rest.
   */
  private saveParts(record: EntityRecordResponse): void {
    const parts = this.parts().filter(part => part.changed());
    concat(EMPTY, ...parts.map(part => part.save(record.id))).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      complete: () => {
        this.completeSave();
        this.onSaved(record);
        this.goOn(record.id);
      },
      error: (e: ApiError) => {
        this.completeSave();
        this.goOn(null);
        this.recordStored(record);
        this.error.set(this.lang.errorText(e));
        this.announcer.announce(this.lang.errorText(e), 'assertive');
      },
    });
  }

  /**
   * A15-T4: a save refused as a likely duplicate. The refusal does not say
   * whether a reason would let it through, so the check route (which writes
   * nothing) is asked what saving these values would do.
   */
  private onDuplicateRefusal(data: Record<string, unknown>, found: NonNullable<ApiError['duplicates']>): void {
    const notice: DuplicateNotice = { refused: true, action: 'block', matches: found.matches, hidden: found.hidden };
    this.duplicateNotice.set(notice);
    // Resolved here, not at construction: most forms never meet a refusal.
    this.formInjector.get(DuplicatesService).check(this.entityLogicalName, data, this.id()).subscribe({
      next: r => {
        if (this.duplicateNotice() === notice && r.action) this.duplicateNotice.set({ ...notice, action: r.action });
      },
      error: () => undefined,
    });
  }

  /**
   * Called after a successful save. Both create and update stay on the
   * record — navigating to the list on every save threw away the operator's
   * context and gave no confirmation beyond the page changing, indistinguishable
   * from a Cancel. `record` is replaced above before this runs, so the next
   * save carries the `row_version` the server just returned rather than a
   * stale one.
   *
   * A **create** additionally swaps the route to the new record's own form
   * (`id` moves from absent to the new id) — the form has no record id yet
   * because it comes from the route, so this is what turns the "New" form
   * into the saved record's form instead of leaving it pointed at a create
   * that already happened (which would insert a duplicate on the next save).
   *
   * The saved record is read again, with `confirmSaved`'s "Saved" beside its
   * name for `SAVED_CONFIRMATION_MS`.
   */
  protected onSaved(record: EntityRecordResponse): void {
    this.recordStored(record);
    this.editing.set(false);
    if (!this.unsaved()) this.confirmSaved();
    this.announcer.announce(this.formInjector.get(LangService).translate('xrmForm.saved'));
  }

  /**
   * The fields hold what is stored, and a record that was new has its own
   * address. What somebody typed since it was sent is not stored: it stays.
   */
  private recordStored(record: EntityRecordResponse): void {
    if (!this.isEdit()) {
      this.takingAddress = true;
      const there = this.router.navigate(entityFormRoute(this.entityLogicalName), { queryParams: { id: record.id } });
      void Promise.resolve(there).finally(() => { this.takingAddress = false; });
    }
    const fg = this.form();
    const stored = record.data as Record<string, unknown>;
    const typed = Object.keys(this.sent).filter(name =>
      [this.sent[name], stored[name]].every(known => !sameValue(fg.get(name)?.value, known)));
    fg.patchValue(Object.fromEntries(Object.entries(stored).filter(([name]) => !typed.includes(name))));
    fg.markAsPristine();
    for (const name of typed) fg.get(name)?.markAsDirty();
    this.dirty.set(typed.length > 0);
  }

  cancel(): void {
    this.router.navigate(entityListRoute(this.entityLogicalName));
  }

  /** The list route as a link target, for a breadcrumb rendered as a real anchor. */
  listLink(): string[] {
    return entityListRoute(this.entityLogicalName);
  }

  // ── Tab navigation ────────────────────────────────────────────────────────

  selectTab(tab: string): void {
    this.activeTab.set(tab);
  }

  // ── Template helpers ──────────────────────────────────────────────────────

  /** True when a control for `name` exists in the current form. */
  hasCtrl(name: string): boolean {
    return !!this.form().get(name);
  }

  /** Returns the display label for a field from the loaded schema. */
  label(name: string): string {
    return this.schema()?.fields.find(f => f.name === name)?.display_name ?? name;
  }

  // ── Business-rule helpers (D-789 section 5) ──────────────────────────────

  /** The lock on `name` for this user (a rule's, or their own rights), or `null`. */
  fieldLock(name: string): FieldLockState | null {
    return this.fieldPolicies().get(name) ?? null;
  }

  /** `hidden`: not shown and not editable. */
  isHidden(name: string): boolean {
    return this.fieldLock(name)?.effect === 'hidden';
  }

  /** `disabled`: shown read-only, not editable. */
  isDisabled(name: string): boolean {
    return this.fieldLock(name)?.effect === 'disabled';
  }

  /** The rule that locks `name` (display name, else name), or `null` when none does. */
  lockReason(name: string): string | null {
    return this.fieldLock(name)?.ruleName ?? null;
  }

  /**
   * Field-attached `error` policies firing on the current values, and
   * (A11-T3) a firing `required` policy on an empty field.
   */
  ruleMessages(name: string): readonly FieldRuleMessage[] {
    // They are about the next save; nothing is being changed yet.
    if (this.reading()) return NO_RULE_MESSAGES;
    const messages = this.fieldErrors().get(name) ?? NO_RULE_MESSAGES;
    const rule = this.ruleOutcome().required.get(name);
    if (rule === undefined || !isEmptyFieldValue(this.recordValue()[name])) return messages;
    const text = this.formInjector.get(LangService).translate('xrmForm.fieldError.required');
    return [{ message: text, severity: 'error', ruleName: rule }, ...messages];
  }

  /**
   * A11-T3: evaluates the rules' expressions on `record` and publishes the
   * answers; an older run's answers are dropped. An expression that does not
   * evaluate to a boolean is left out (unknown).
   */
  private async evaluateRuleExpressions(record: Readonly<Record<string, unknown>>): Promise<void> {
    const expressions = this.ruleExpressionList();
    const run = ++this.expressionRun;
    if (!expressions.length) {
      if (this.expressionResults().size) this.expressionResults.set(new Map());
      return;
    }
    const schema = this.schema();
    if (!schema) return;
    const evaluator = this.formInjector.get(RulesEvaluatorService);
    const types = rulesTypesOf(schema.fields ?? []);
    const context = { now: new Date().toISOString(), fields: { ...record } };
    const results = new Map<string, boolean>();
    try {
      for (const expression of expressions) {
        const answer = await evaluator.evaluate(expression, types, context);
        if (answer.ok && typeof answer.value === 'boolean') results.set(expression, answer.value);
      }
    } catch {
      // No evaluator (the module failed to load): the rules stay unknown and
      // do not fire; the server decides the write.
      return;
    }
    if (run === this.expressionRun) this.expressionResults.set(results);
  }

  /** A required field a rule locks and that is empty: saving fails naming field and rule (section 3.4). */
  isRequiredLocked(name: string): boolean {
    const lock = this.fieldLock(name);
    return !!lock && !lock.whole && this.required(name) && isEmptyFieldValue(this.recordValue()[name]);
  }

  /** Whether a specific field is required per schema. */
  required(name: string): boolean {
    return this.schema()?.fields.find(f => f.name === name)?.is_required ?? false;
  }

  /**
   * Allowed values of a `choice` field, straight from the loaded schema —
   * so a subclass template renders the options the backend will actually
   * accept, and a metadata edit needs no template change. Empty array for a
   * missing field or any non-choice type.
   */
  choices(name: string): string[] {
    const f = this.schema()?.fields.find(f => f.name === name);
    if (f?.field_type !== 'choice') return [];
    return (f.options as ChoiceOptions | null)?.choices ?? [];
  }
}
