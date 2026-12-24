import { describe, expect, it } from 'vitest';
import { principalRef, reassignBody, summarizeAssign } from './record-access';

describe('handing records over', () => {
  const team = { kind: 'team' as const, id: 't1', label: 'Support' };

  it('names the new owner the way the route finds one: exactly one field', () => {
    expect(principalRef({ kind: 'user', id: 'u1', label: 'ann@example.com' })).toEqual({ user_email: 'ann@example.com' });
    expect(principalRef(team)).toEqual({ team_name: 'Support' });
    expect(reassignBody('ticket', 'r1', team)).toEqual({ entity: 'ticket', record_id: 'r1', team_name: 'Support' });
  });

  it('counts a batch record by record', () => {
    expect(summarizeAssign([
      { recordId: 'a', ok: true },
      { recordId: 'b', ok: false, error: 'Forbidden' },
      { recordId: 'c', ok: true },
    ])).toEqual({ succeeded: 2, failed: [{ recordId: 'b', ok: false, error: 'Forbidden' }] });
  });
});
