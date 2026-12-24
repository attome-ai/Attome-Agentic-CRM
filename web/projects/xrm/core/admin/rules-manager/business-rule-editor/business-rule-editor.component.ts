import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ApiError, LangService, TranslatePipe, UnsavedWork } from '@attome/base';
import { MenuComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import {
  AdminService, AttributeMeta, AudienceRoleOption, BusinessRule, BusinessRulesService, CONDITION_SYSTEM_FIELDS, EntityMeta, PolicyDef, PolicyType, RuleEditorWarning,
  RuleIssue, apiName, conditionFieldKind, conditionHasExpression,
} from '@attome/xrm/core/admin/data';
import { ConditionGroupComponent, RuleField, RuleValueComponent } from '@attome/xrm/core/admin/conditions';
import { ExpressionEditorComponent } from '@attome/xrm/core/admin/expression-editor';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { EntityNamePipe, EntityNames, PERSON, ShippedNamePipe } from '@attome/xrm/core/shipped-names';
import { catchError, map, of, switchMap } from 'rxjs';
import { stateOf, toneOf } from '../rule-state';
import { EFFECTS, FormulaDraft, RuleDraft, bodyOf, draftOf, formulaOf, formulaPatch, isOnField, issuesIn } from './rule-draft';
import { RuleTrialComponent } from './rule-trial.component';

/** What the server warns of that has words of its own here. */
const WARNINGS: ReadonlySet<string> = new Set(['required_field_locked', 'rule_applies_to_admins', 'no_matching_users', 'set_value_conflict', 'locks_everyone']);

/**
 * One rule: what it is called, whom it applies to, when, and what it then
 * does. Saving puts it in force and keeps a version of it. The rules that are
 * one formula have that formula in place of conditions and effects.
 */
@Component({
  selector: 'xrm-business-rule-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ConditionGroupComponent, EntityNamePipe, ExpressionEditorComponent, MenuComponent, PageHeaderComponent, RuleTrialComponent, RuleValueComponent, ShippedNamePipe,
    StatusComponent, TranslatePipe, TypePickerComponent,
  ],
  templateUrl: './business-rule-editor.component.html',
  styles: `
    .roles { columns: 14rem; }
    .roles > label { break-inside: avoid; }
    .order { max-inline-size: 20rem; }
    .effects { display: grid; gap: 1rem; margin: 0; padding: 0; list-style: none; }
    .effects > li { display: grid; gap: .5rem; padding-block-end: 1rem; border-block-end: 1px solid var(--color-border); }
    .effects > li[data-wrong] { padding-inline-start: .75rem; border-inline-start: 2px solid var(--color-danger); }
    .line { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; }
    .line > strong { flex: 0 1 12rem; }
    .line > :is(select, input, xrm-rule-value, xrm-expression-editor) { flex: 1 1 10rem; inline-size: auto; min-inline-size: 0; }
    .line > .grows { flex-grow: 3; }
    .notice ul { margin: 0; padding-inline-start: 1.25rem; }
  `,
})
export class BusinessRuleEditorComponent {
  private readonly service = inject(BusinessRulesService);
  private readonly admin = inject(AdminService);
  private readonly lang = inject(LangService);
  private readonly names = inject(EntityNames);
  private readonly fieldNames = inject(FieldNames);
  private readonly destroyed = inject(DestroyRef);

  /** The rule as it is saved; null while a new one is written. */
  readonly rule = input<BusinessRule | null>(null);
  readonly entities = input.required<readonly EntityMeta[]>();
  readonly staffRoles = input<readonly AudienceRoleOption[]>([]);
  readonly portalRoles = input<readonly AudienceRoleOption[]>([]);
  /** The rule as it is saved now. */
  readonly saved = output<BusinessRule>();

  protected readonly effects = EFFECTS;
  protected readonly audiences = ['all', 'roles'] as const;
  protected readonly severities = ['error', 'warning'] as const;
  protected readonly isOnField = isOnField;
  protected readonly stateOf = stateOf;
  protected readonly toneOf = toneOf;

  readonly draft = signal<RuleDraft>(draftOf(null));
  readonly formula = signal<FormulaDraft | null>(null);
  /** The rule as it was read, to tell whether something was changed. */
  private readonly kept = signal('');
  /** Somebody gave it an API name of their own. */
  protected readonly named = signal(false);
  private readonly attributes = signal<readonly AttributeMeta[]>([]);
  protected readonly noFields = signal(false);

  readonly busy = signal(false);
  readonly conflict = signal(false);
  protected readonly fault = signal('');
  readonly faults = signal<readonly RuleIssue[]>([]);
  protected readonly done = signal<{ tone: 'good' | 'warning'; words: string } | null>(null);
  protected readonly warnings = signal<readonly RuleEditorWarning[]>([]);

  readonly dirty = computed(() => this.written() !== this.kept());
  protected readonly heading = computed(() => {
    const rule = this.rule();
    return rule ? this.names.shipped(rule.display_name?.trim() || rule.name) : this.lang.translate('businessRules.rule.new');
  });

  /** Every field of the record type. */
  readonly fields = computed<readonly RuleField[]>(() => this.attributes().filter(field => field.is_active).map(field => {
    const options = field.options as { choices?: string[]; option_labels?: Record<string, string> | null } | null | undefined;
    const label = this.lang.current() === 'ar' ? this.fieldNames.of(untracked(this.draft).entity, field.logicalname) : field.name || field.logicalname;
    return {
      name: field.logicalname, label: field.is_sensitive ? this.lang.translate('businessRules.field.sensitive', { name: label }) : label, kind: conditionFieldKind(field) ?? null,
      choices: options?.choices ?? [], choiceLabels: options?.option_labels, target: field.lookup_entity_name, formula: field.field_type === 'formula',
    };
  }));
  /** What a condition can look at: also who a record belongs to. */
  protected readonly readable = computed<readonly RuleField[]>(() => [
    ...this.fields().filter(field => field.kind !== null),
    ...(this.fields().length ? CONDITION_SYSTEM_FIELDS.map((name): RuleField => ({
      name, label: this.lang.translate(`businessRules.field.${name}`), kind: 'lookup', choices: [], target: name === 'owner_ref' ? PERSON : 'organization',
    })) : []),
  ]);
  protected readonly portalGroups = computed(() => {
    const groups = new Map<string, AudienceRoleOption[]>();
    for (const role of this.portalRoles()) groups.set(role.portal ?? '', [...(groups.get(role.portal ?? '') ?? []), role]);
    return [...groups].map(([portal, roles]) => ({ portal, roles }));
  });

  /** What is still missing or cannot work, known without asking the server. */
  readonly missing = computed<readonly string[]>(() => {
    const { policies, condition, applies_to, role_ids, portal_role_ids } = this.draft();
    if (this.formula() || !this.dirty()) return [];
    const locks = policies.some(({ type }) => type === 'hidden' || type === 'disabled');
    return [
      ...(locks && conditionHasExpression(condition) ? ['businessRules.issue.lockWithFormula'] : []),
      ...(applies_to === 'roles' && !role_ids.length && !portal_role_ids.length ? ['businessRules.issue.noRoles'] : []),
      ...(policies.length ? [] : ['businessRules.issue.noEffect']),
    ];
  });
  readonly ready = computed(() => {
    const { entity, name, display_name } = this.draft();
    if (this.busy() || !this.dirty()) return false;
    return this.formula() ? !!this.formula()?.expression.trim() : !!entity && !!name.trim() && !!display_name.trim() && !this.missing().length;
  });
  protected readonly wrongPlaces = computed(() => this.faults().map(one => one.path));

  constructor() {
    effect(() => {
      const rule = this.rule();
      untracked(() => this.take(rule));
    });
    const entityId = computed(() => this.entities().find(one => one.logicalname === this.draft().entity)?.id ?? null);
    effect(() => {
      const id = entityId();
      untracked(() => this.readFields(id));
    });
    inject(UnsavedWork).watch(() => this.dirty());
  }

  private written(): string { return JSON.stringify([this.draft(), this.formula()]); }

  private take(rule: BusinessRule | null): void {
    this.draft.set(draftOf(rule));
    this.formula.set(formulaOf(rule));
    this.kept.set(this.written());
    this.warnings.set(rule?.warnings ?? []);
    this.faults.set([]);
    this.fault.set('');
    this.conflict.set(false);
  }

  private readFields(entityId: string | null): void {
    this.noFields.set(false);
    this.attributes.set([]);
    if (!entityId) return;
    this.admin.getEntity(entityId).pipe(takeUntilDestroyed(this.destroyed)).subscribe({
      next: entity => { if (entity.logicalname === this.draft().entity) this.attributes.set(entity.attributes); },
      error: () => this.noFields.set(true),
    });
  }

  patch(change: Partial<RuleDraft>): void {
    this.draft.update(draft => ({ ...draft, ...change }));
    this.done.set(null);
  }

  protected patchFormula(change: Partial<FormulaDraft>): void {
    this.formula.update(formula => formula && { ...formula, ...change });
    this.done.set(null);
  }

  /** A new rule's API name follows its name until somebody writes one. */
  protected rename(name: string): void { this.patch({ display_name: name, ...(this.rule() || this.named() ? {} : { name: apiName(name) }) }); }

  /** Conditions and effects name fields, so another record type begins without any. */
  setEntity(entity: string): void { if (entity !== this.draft().entity) this.patch({ entity, condition: { all: [] }, policies: [] }); }

  protected toggleRole(id: string): void { this.patch({ role_ids: toggled(this.draft().role_ids, id) }); }
  protected togglePortalRole(id: string): void { this.patch({ portal_role_ids: toggled(this.draft().portal_role_ids, id) }); }

  protected fieldOf(name: string | undefined): RuleField | undefined { return this.fields().find(field => field.name === name); }

  /** The fields one kind of effect can be on. */
  protected fieldsFor(type: PolicyType): readonly RuleField[] {
    if (type === 'set_value') return this.fields().filter(field => !field.formula);
    return type === 'allowed_values' ? this.fields().filter(field => field.choices.length) : this.fields();
  }

  add(type: PolicyType): void {
    const field = type === 'error' || !isOnField(type) ? undefined : this.fieldsFor(type).at(0)?.name;
    this.patch({ policies: [...this.draft().policies, { type, ...(field ? { field } : {}), ...(type === 'allowed_values' ? { value: [] } : {}) }] });
  }

  change(at: number, change: Partial<PolicyDef>): void { this.replace(at, { ...this.draft().policies[at], ...change }); }

  /** A value belongs to the field it was chosen for. */
  protected setField(at: number, field: string): void {
    const { type, message, severity, mode } = this.draft().policies[at];
    this.replace(at, { type, ...(field ? { field } : {}), message, severity, mode, ...(type === 'allowed_values' ? { value: [] } : {}) });
  }

  protected setSource(at: number, source: string): void {
    const { type, field, mode } = this.draft().policies[at];
    this.replace(at, { type, field, mode, ...(source === 'formula' ? { expression: '' } : {}) });
  }

  protected setValue(at: number, value: unknown): void {
    const { type, field, mode } = this.draft().policies[at];
    this.replace(at, { type, field, mode, ...(value === undefined ? {} : { value }) });
  }

  protected move(at: number, by: -1 | 1): void {
    const policies = [...this.draft().policies];
    policies.splice(at + by, 0, ...policies.splice(at, 1));
    this.patch({ policies });
  }

  protected remove(at: number): void { this.patch({ policies: this.draft().policies.filter((_, i) => i !== at) }); }

  private replace(at: number, policy: PolicyDef): void { this.patch({ policies: this.draft().policies.map((one, i) => (i === at ? policy : one)) }); }

  protected isWrong(at: number): boolean { return this.wrongPlaces().some(path => path === `policies[${at}]` || path.startsWith(`policies[${at}].`)); }

  /** Where a fault is, as the page calls that place. */
  protected placeOf(path: string): string {
    const line = /^policies\[(\d+)\]/.exec(path);
    if (line) return this.lang.translate('businessRules.place.effect', { n: Number(line[1]) + 1 });
    return this.lang.translate(path.startsWith('condition') ? 'businessRules.place.condition' : 'businessRules.place.rule');
  }

  protected warningText({ code, field, message }: RuleEditorWarning): string {
    return WARNINGS.has(code) ? this.lang.translate(`businessRules.warning.${code}`, { field: this.fieldOf(field ?? '')?.label ?? field ?? '' }) : message;
  }

  /** Asks the server what is wrong with the rule as it stands here; nothing is saved. */
  check(): void {
    this.begin();
    this.service.validate(bodyOf(this.draft())).pipe(takeUntilDestroyed(this.destroyed)).subscribe({
      next: ({ valid, issues, warnings }) => {
        this.busy.set(false);
        this.faults.set(issues);
        this.warnings.set(warnings);
        if (valid) this.done.set({ tone: 'good', words: this.lang.translate('businessRules.rule.valid') });
      },
      error: (e: ApiError) => this.fail(e),
    });
  }

  /** Saves the rule, which puts it in force, and keeps this version of it. */
  save(): void {
    if (!this.ready()) return;
    const [rule, formula, draft] = [this.rule(), this.formula(), this.draft()];
    this.begin();
    (rule ? this.service.update(rule.id, formula ? formulaPatch(formula, draft) : bodyOf(draft), rule.row_version) : this.service.create(bodyOf(draft))).pipe(
      switchMap(saved => this.service.publish(saved.id).pipe(
        map(kept => ({ rule: { ...kept, warnings: saved.warnings }, why: '' })),
        catchError((e: ApiError) => of({ rule: saved, why: this.lang.errorText(e) })),
      )),
      takeUntilDestroyed(this.destroyed),
    ).subscribe({
      next: ({ rule: saved, why }) => {
        this.busy.set(false);
        this.take(saved);
        this.saved.emit(saved);
        const words = saved.is_active ? 'businessRules.rule.saved' : 'businessRules.rule.savedOff';
        this.done.set(why ? { tone: 'warning', words: this.lang.translate('businessRules.rule.notKept', { why }) } : { tone: 'good', words: this.lang.translate(words) });
      },
      error: (e: ApiError) => this.fail(e),
    });
  }

  /** After somebody else's change: the rule as it is now, without what was changed here. */
  protected reload(): void {
    const id = this.rule()?.id;
    if (!id) return;
    this.service.get(id).pipe(takeUntilDestroyed(this.destroyed)).subscribe({
      next: rule => {
        this.take(rule);
        this.saved.emit(rule);
      },
      error: (e: ApiError) => this.fail(e),
    });
  }

  private begin(): void {
    this.busy.set(true);
    this.fault.set('');
    this.faults.set([]);
    this.done.set(null);
    this.conflict.set(false);
  }

  private fail(error: ApiError): void {
    this.busy.set(false);
    if (error.kind === 'version_conflict') return this.conflict.set(true);
    const faults = error.kind === 'validation' ? issuesIn(error.message ?? '') : [];
    this.faults.set(faults);
    if (!faults.length) this.fault.set(this.lang.errorText(error));
  }
}

function toggled(held: readonly string[], id: string): string[] { return held.includes(id) ? held.filter(one => one !== id) : [...held, id]; }
