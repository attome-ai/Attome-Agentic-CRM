import type { Tone } from '@attome/base/ui';
import type { BusinessRule } from '@attome/xrm/core/admin/data';

/** How a rule stands; `businessRules.state.*` has the words. */
export type RuleState = 'on' | 'off' | 'nobody' | 'stopped' | 'unreadable';

const TONES: Record<RuleState, Tone> = { on: 'good', off: 'neutral', nobody: 'warning', stopped: 'warning', unreadable: 'danger' };

/** What stands most in the way of a rule comes first. Pure. */
export function stateOf(rule: Pick<BusinessRule, 'load_error' | 'disabled_reason' | 'is_active' | 'applies_to_nobody'>): RuleState {
  if (rule.load_error) return 'unreadable';
  if (rule.disabled_reason) return 'stopped';
  if (!rule.is_active) return 'off';
  return rule.applies_to_nobody ? 'nobody' : 'on';
}

export function toneOf(rule: Parameters<typeof stateOf>[0]): Tone { return TONES[stateOf(rule)]; }
