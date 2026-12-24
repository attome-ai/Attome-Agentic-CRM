import { describe, expect, it } from 'vitest';
import { stateOf, toneOf } from './rule-state';

const ON = { load_error: null, disabled_reason: null, is_active: true, applies_to_nobody: false };

describe('stateOf', () => {
  it('names what stands most in the way of a rule', () => {
    expect(stateOf(ON)).toBe('on');
    expect(stateOf({ ...ON, applies_to_nobody: true })).toBe('nobody');
    expect(stateOf({ ...ON, applies_to_nobody: true, is_active: false })).toBe('off');
    expect(stateOf({ ...ON, is_active: false, disabled_reason: 'field_deleted:region' })).toBe('stopped');
    expect(stateOf({ ...ON, disabled_reason: 'field_deleted:region', load_error: 'bad condition' })).toBe('unreadable');
  });

  it('colours a rule by its state', () => {
    expect([toneOf(ON), toneOf({ ...ON, is_active: false }), toneOf({ ...ON, load_error: 'x' })]).toEqual(['good', 'neutral', 'danger']);
  });
});
