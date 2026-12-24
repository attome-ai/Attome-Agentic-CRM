import type { BusinessRule, BusinessRuleBody, BusinessRulePatch, ConditionTree, PolicyDef, PolicyType, RuleAppliesTo, RuleIssue, RuleSeverity } from '@attome/xrm/core/admin/data';
import { isConditionAll, isConditionAny } from '@attome/xrm/core/admin/data';
import type { ConditionGroup } from '@attome/xrm/core/admin/conditions';

/** What a rule can do, in the order it is offered. */
export const EFFECTS: readonly PolicyType[] = ['hidden', 'disabled', 'required', 'allowed_values', 'error', 'set_value', 'add_tag', 'remove_tag'];

/** Whether an effect is on a field; a tag is on the record. */
export function isOnField(type: PolicyType): boolean { return type !== 'add_tag' && type !== 'remove_tag'; }

/** A rule while it is being written. */
export interface RuleDraft {
  entity: string;
  /** Its API name. */
  name: string;
  display_name: string;
  description: string;
  applies_to: RuleAppliesTo;
  role_ids: string[];
  portal_role_ids: string[];
  /** Always a group here; a single stored condition becomes a group of one. */
  condition: ConditionGroup;
  policies: PolicyDef[];
  is_active: boolean;
  display_order: number;
}

/** A rule of the kinds that are one formula (`visibility`, `requirement`, `policy`, `routing`). */
export interface FormulaDraft { target_field: string; expression: string; message: string; severity: RuleSeverity }

function grouped(condition: ConditionTree | null): ConditionGroup {
  if (!condition) return { all: [] };
  return isConditionAll(condition) || isConditionAny(condition) ? condition : { all: [condition] };
}

export function draftOf(rule: BusinessRule | null): RuleDraft {
  return {
    entity: rule?.entity_logicalname ?? '', name: rule?.name ?? '', display_name: rule?.display_name ?? '', description: rule?.description ?? '',
    applies_to: rule?.applies_to ?? 'all',
    role_ids: (rule?.roles ?? []).filter(role => !role.portal_role && role.live).map(role => role.id),
    portal_role_ids: (rule?.roles ?? []).filter(role => role.portal_role).map(role => role.id),
    condition: grouped(rule?.condition ?? null), policies: (rule?.policies ?? []).map(effect => ({ ...effect })),
    is_active: rule?.is_active ?? true, display_order: rule?.display_order ?? 0,
  };
}

/** The formula of a rule that is one; null for every other rule. */
export function formulaOf(rule: BusinessRule | null): FormulaDraft | null {
  if (!rule || rule.kind === 'business') return null;
  return { target_field: rule.target_field ?? '', expression: rule.expression ?? '', message: rule.message ?? '', severity: rule.severity === 'warning' ? 'warning' : 'error' };
}

/** An effect with only what its kind uses; the server refuses the rest. Pure. */
export function cleanPolicy({ type, field, message, severity, value, expression, mode }: PolicyDef): PolicyDef {
  const said = message?.trim();
  switch (type) {
    case 'hidden':
    case 'disabled': return { type, field: field ?? '' };
    case 'error': return { type, message: said ?? '', severity: severity ?? 'error', ...(field ? { field } : {}) };
    case 'set_value': return { type, field: field ?? '', mode: mode ?? 'always', ...(expression !== undefined ? { expression } : value !== undefined ? { value } : {}) };
    case 'required': return { type, field: field ?? '', ...(said ? { message: said } : {}) };
    case 'allowed_values': return { type, field: field ?? '', value: value ?? [], ...(said ? { message: said } : {}) };
    case 'add_tag':
    case 'remove_tag': return { type, value: typeof value === 'string' ? value.trim() : '' };
  }
}

/** The whole rule for the server. Empty texts are sent, for they clear what is stored. Pure. */
export function bodyOf(draft: RuleDraft): BusinessRuleBody {
  const some = draft.applies_to === 'roles';
  return {
    entity: draft.entity, name: draft.name.trim(), kind: 'business', display_name: draft.display_name.trim(), description: draft.description.trim(),
    applies_to: draft.applies_to, role_ids: some ? draft.role_ids : [], portal_role_ids: some ? draft.portal_role_ids : [],
    condition: draft.condition, policies: draft.policies.map(cleanPolicy), is_active: draft.is_active, display_order: draft.display_order,
  };
}

export function formulaPatch(formula: FormulaDraft, { is_active, display_order }: Pick<RuleDraft, 'is_active' | 'display_order'>): BusinessRulePatch {
  return {
    target_field: formula.target_field.trim() || null, expression: formula.expression, message: formula.message.trim() || null, severity: formula.severity,
    is_active, display_order,
  };
}

/** The faults in a refused save, which the server writes as `place: what; place: what`. Pure. */
export function issuesIn(message: string): RuleIssue[] {
  return message.split(/; (?=[\w-]+[^:;]*: )/).flatMap(part => {
    const found = /^((?:condition|policies|entity|name|display_name|applies_to|role_ids|portal_role_ids)\b[^:]*): (.+)$/s.exec(part.trim());
    return found ? [{ path: found[1].trim(), code: 'invalid', message: found[2].trim() }] : [];
  });
}
