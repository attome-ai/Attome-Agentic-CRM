import { InjectionToken } from '@angular/core';
import type { ApiComponents, ApiError } from '@attome/base';
import { evaluateBusinessRuleCondition, type FieldKindResolver } from './business-rule-condition';
import type { BusinessRuleClient, RuleSeverity } from '@attome/xrm/core/admin/data';

/**
 * D-789 §3.3/§5 — what the business rules delivered with `/schema` mean for
 * one form's fields, and the token through which `<xrm-base-form>` hands
 * that to `attome-field-input` and `*xrmFieldVisible`.
 *
 * `disabled` = shown read-only, not editable; `hidden` = not shown and not
 * editable. Across every rule whose condition holds, per field the most
 * restrictive wins (`hidden` > `disabled` > none); among equal effects the
 * first rule in delivery (display) order names the lock — exactly
 * `attome_core::business_rules::combine_locks`. Hidden is **not** read
 * security, and none of this is enforcement: the server refuses a write that
 * changes a locked field (422 `field_locked`).
 */
export type FieldLockEffect = 'hidden' | 'disabled';

export interface FieldLockState {
  effect: FieldLockEffect;
  /** The rule's name as people read it; null when no rule locks the field but the person's own rights, or the system fills it. */
  ruleName: string | null;
  /** The whole record is only viewed, or read before it is edited: the form says so once, so its fields need not. */
  whole?: boolean;
}

/** A field-attached `error` policy that fires live (shown, never blocking). */
export interface FieldRuleMessage {
  message: string;
  severity: RuleSeverity;
  ruleName: string;
}

export interface FieldPolicyOutcome {
  locks: ReadonlyMap<string, FieldLockState>;
  errors: ReadonlyMap<string, readonly FieldRuleMessage[]>;
  /** A6-T2: field to the values the firing `allowed_values` policies allow (their intersection). */
  allowed: ReadonlyMap<string, readonly string[]>;
  /** A11-T3: field to the first rule whose `required` policy fires on it. */
  required: ReadonlyMap<string, string>;
}

/**
 * A11-T3: every expression the delivered rules' conditions hold, once each,
 * for the rules evaluator to answer. Pure.
 */
export function ruleExpressions(rules: readonly BusinessRuleClient[]): string[] {
  const out = new Set<string>();
  const walk = (tree: unknown): void => {
    if (!tree || typeof tree !== 'object') return;
    const node = tree as { all?: unknown[]; any?: unknown[]; expression?: unknown };
    if (typeof node.expression === 'string') out.add(node.expression);
    for (const child of node.all ?? node.any ?? []) walk(child);
  };
  for (const rule of rules) {
    if (rule.needs_evaluator) walk(rule.condition);
  }
  return [...out];
}

/** A6-T2: what to do with a field's value under its allowed list. Pure. */
export type AllowedAction = { kind: 'keep' } | { kind: 'clear' } | { kind: 'fill'; value: string };

/**
 * An empty field with exactly one allowed value is filled with it; a value
 * that is not allowed is cleared; anything else stays. A multi-choice value
 * is cleared when any of its items is not allowed.
 */
export function reconcileAllowed(value: unknown, allowed: readonly string[]): AllowedAction {
  if (isEmptyFieldValue(value)) {
    return allowed.length === 1 ? { kind: 'fill', value: allowed[0] } : { kind: 'keep' };
  }
  const items = Array.isArray(value) ? value.map(String) : [String(value)];
  return items.every(v => allowed.includes(v)) ? { kind: 'keep' } : { kind: 'clear' };
}

const RANK: Record<FieldLockEffect, number> = { disabled: 1, hidden: 2 };

/** The rule's label: its display name when it has one. */
export function ruleLabel(rule: Pick<BusinessRuleClient, 'name' | 'display_name'>): string {
  const d = rule.display_name?.trim();
  return d ? d : rule.name;
}

/**
 * Evaluates every delivered rule against `record` and combines the result.
 * A condition the client cannot decide (`null`) counts as true — fail
 * closed, as on the server (design §3.2) — except (A11-T3) a rule waiting
 * for the rules evaluator (`needs_evaluator`): until `expressions` answers
 * its expressions it does not fire, so the form shows nothing it cannot yet
 * know; the server still decides the write.
 */
export function computeFieldPolicies(
  rules: readonly BusinessRuleClient[],
  record: Readonly<Record<string, unknown>>,
  kindOf: FieldKindResolver,
  expressions?: ReadonlyMap<string, boolean>,
): FieldPolicyOutcome {
  const locks = new Map<string, FieldLockState>();
  const errors = new Map<string, FieldRuleMessage[]>();
  const allowed = new Map<string, string[]>();
  const required = new Map<string, string>();
  for (const rule of rules) {
    const holds = evaluateBusinessRuleCondition(rule.condition, record, kindOf, expressions);
    if (holds === false || (holds === null && rule.needs_evaluator)) continue;
    const label = ruleLabel(rule);
    for (const p of rule.policies) {
      if (!p.field) continue;
      if (p.type === 'hidden' || p.type === 'disabled') {
        const existing = locks.get(p.field);
        if (!existing || RANK[p.type] > RANK[existing.effect]) {
          locks.set(p.field, { effect: p.type, ruleName: label });
        }
      } else if (p.type === 'error') {
        const list = errors.get(p.field) ?? [];
        list.push({ message: p.message ?? '', severity: p.severity ?? 'error', ruleName: label });
        errors.set(p.field, list);
      } else if (p.type === 'allowed_values') {
        const codes = Array.isArray(p.value) ? p.value.map(String) : [];
        const earlier = allowed.get(p.field);
        allowed.set(p.field, earlier ? earlier.filter(c => codes.includes(c)) : codes);
      } else if (p.type === 'required') {
        if (!required.has(p.field)) required.set(p.field, label);
      }
    }
  }
  return { locks, errors, allowed, required };
}

/**
 * What `<xrm-base-form>` provides to its content. Every member reads the
 * host form's signals, so a template or `computed` calling it re-renders
 * when the record or the rules change.
 */
export interface XrmFieldPolicy {
  /** The lock on `field` for this user and record, or `null`. */
  lock(field: string): FieldLockState | null;
  /** Field-attached `error` policies firing on the current values. */
  ruleErrors(field: string): readonly FieldRuleMessage[];
  /** The last save's refusal naming this field (`field_locked`, `rule_violation`), or `null`. */
  serverError(field: string): string | null;
  /** A required field that a rule locks and that is empty: the save will fail (§3.4). */
  requiredLocked(field: string): boolean;
  /** The field's current value (stored overlaid with the form's), for a read-only display. */
  value(field: string): unknown;
  /** All of the record's current values: an amount to read needs its currency, an id its record type. */
  record?(): Readonly<Record<string, unknown>>;
  /** A6-T2: the values the rules allow for `field` now, or `null` when they do not limit it. */
  allowedValues?(field: string): readonly string[] | null;
  /** A6-T2: the value the rules just cleared from `field`, while it can be undone. */
  clearedValue?(field: string): { previous: string } | null;
  /** A6-T2: puts the cleared value back. */
  undoClear?(field: string): void;
  /** The record is being read and may be edited: a field offers to start with itself. */
  reading?(): boolean;
  /** Turns the record's values into fields and goes to this one. */
  edit?(field: string): void;
}

export const XRM_FIELD_POLICY = new InjectionToken<XrmFieldPolicy>('XRM_FIELD_POLICY');

/**
 * A `warning`-severity `error` policy that fired on a successful generic
 * write (D-791 rule 6): the additive `warnings` list of the create, update
 * and upsert responses: the generated `RuleWarning` (the editor's warning is
 * `RuleEditorWarning`).
 */
export type RuleWriteWarning = ApiComponents['schemas']['RuleWarning'];

/** The write response's `warnings` (absent when there are none). */
export function writeWarnings(response: unknown): RuleWriteWarning[] {
  const list = (response as { warnings?: unknown } | null)?.warnings;
  if (!Array.isArray(list)) return [];
  return list.filter((w): w is RuleWriteWarning =>
    typeof w === 'object' && w !== null
    && typeof (w as RuleWriteWarning).message === 'string'
    && typeof (w as RuleWriteWarning).rule_name === 'string');
}

/** The error codes whose body names a locked field (`AppError::FieldLocked`). */
export const FIELD_LOCKED_CODES: readonly string[] = ['field_locked', 'field_locked_required'];

/**
 * The fields a failed save names, keyed by field logical name, valued with
 * the message to show under it:
 *
 * - `field_locked` / `field_locked_required` (422): `ApiService` keeps the
 *   body's structured members — `details.fields[]` (`LockedField {field,
 *   rule_id, rule_name, effect}`, every locked field) and the top-level
 *   `field` (the first). Only when neither is present (an older server or a
 *   proxy-rewritten body) is the first field read from the message, whose
 *   fixed shape is `'<field>' is locked by the rule '<rule>'…` /
 *   `'<field>' is required but the rule '<rule>' locks it…`
 *   (`attome-types::error::field_locked_message`).
 * - `rule_violation`: `details.field` when the body carries it.
 * - `validation_error` (A3-T1): `details` lists every failing field at once
 *   (`FieldError {field, code, message}`); each goes under its field.
 *   `label` turns a failure's stable `code` into the user's language (A3-T7),
 *   falling back to the server's English message.
 */
export function fieldErrorsFromApiError(
  err: ApiError | null | undefined,
  label: (code: string, message: string) => string = (_code, message) => message,
): Map<string, string> {
  const out = new Map<string, string>();
  if (!err) return out;
  const details = (typeof err.details === 'object' && err.details !== null)
    ? err.details as { fields?: unknown; field?: unknown }
    : null;
  if (err.code && FIELD_LOCKED_CODES.includes(err.code)) {
    const structured = Array.isArray(details?.fields) ? details.fields : [];
    for (const f of structured) {
      const name = (f as { field?: unknown } | null)?.field;
      if (typeof name === 'string' && !out.has(name)) out.set(name, err.message);
    }
    if (out.size === 0 && err.field) out.set(err.field, err.message);
    if (out.size === 0) {
      // Fallback only: the structured members were absent.
      const name = /^'([^']+)'/.exec(err.message)?.[1];
      if (name) out.set(name, err.message);
    }
  } else if (err.kind === 'rule_violation' && typeof details?.field === 'string') {
    out.set(details.field, err.message);
  } else if (err.code === 'validation_error' && Array.isArray(err.details)) {
    for (const failure of err.details as unknown[]) {
      const f = failure as { field?: unknown; code?: unknown; message?: unknown } | null;
      if (typeof f?.field !== 'string' || out.has(f.field)) continue;
      const message = typeof f.message === 'string' ? f.message : '';
      out.set(f.field, typeof f.code === 'string' ? label(f.code, message) : message);
    }
  }
  return out;
}

/** `null`, `undefined`, a blank string or an empty list. */
export function isEmptyFieldValue(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  return false;
}
