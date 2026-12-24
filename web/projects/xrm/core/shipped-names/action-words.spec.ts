import { describe, expect, it } from 'vitest';
import { actionWords } from './action-words';

describe('actionWords', () => {
  it('reads an action code as a sentence', () => {
    expect(actionWords('email.send')).toBe('Send email');
    expect(actionWords('customer.record.create')).toBe('Create customer record');
    expect(actionWords('crm/update_record')).toBe('Update record');
    expect(actionWords('security.role_grant')).toBe('Role grant');
    expect(actionWords('refund')).toBe('Refund');
    expect(actionWords('')).toBe('');
  });
});
