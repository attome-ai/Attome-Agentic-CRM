import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { AiAgentPermissionsComponent, type PermissionReport } from './agent-permissions.component';

const ROOT = 'admin/ai/agents/a1/';
const report = (over: Partial<PermissionReport> = {}): PermissionReport => ({
  run_id: 'r1', agent_ref: 'a1', passed: true, cases: 40, failures: [], failures_truncated: false, over_restricted: 0,
  summary: { cannot_do: ['record.delete'], unreadable_entities: ['lead'], needs_approval: ['email.send', 'record.update'] }, ...over,
});

async function open(runs: unknown[], answer = report()) {
  const stub = adminPage('/api/v1/', { [`${ROOT}permission-tests`]: { items: runs }, [`post ${ROOT}permission-test`]: of(answer) });
  return { ...stub, ...await openInTest(AiAgentPermissionsComponent, { agentId: 'a1' }) };
}

describe('Checking what an agent may do', () => {
  it('says when it was checked last, or that it never was', async () => {
    expect((await open([{ id: 'r0', passed: false, cases: 12, created_at: '2026-12-20T10:00:00Z' }])).text('[data-last]')).toContain('aiPermissions.failed');
  });

  it('says that it never was', async () => {
    expect((await open([])).has('[data-never]')).toBe(true);
  });

  it('shows what it may not do and where a person has to agree', async () => {
    const page = await open([]);
    await page.press('[data-run]');
    expect(page.sent).toEqual([['post', `${ROOT}permission-test`, {}]]);
    expect(page.find('[data-group="approval"]').querySelectorAll('li')).toHaveLength(2);
    expect(page.find('[data-group="cannot"]').querySelectorAll('li')).toHaveLength(1);
    expect(page.find('[data-group="cannotRead"]').querySelectorAll('li')).toHaveLength(1);
    expect(page.has('[data-testid="permission-faults"]')).toBe(false);
  });

  it('shows first what went wrong, and why', async () => {
    const page = await open([], report({ passed: false, failures_truncated: true, failures: [{ action_id: 'record.delete', entity: 'lead', expect: 'refused', got: 'allowed', reason: 'not in the allow-list' }] }));
    await page.press('[data-run]');
    const [row] = page.rows('permission-faults');
    expect(row).toContain('aiPermissions.answers.refused');
    expect(row).toContain('aiPermissions.answers.allowed');
    expect(row).toContain('aiPermissions.reasons.notListed');
    expect(page.page.textContent).toContain('aiPermissions.onlyFirst');
  });
});
