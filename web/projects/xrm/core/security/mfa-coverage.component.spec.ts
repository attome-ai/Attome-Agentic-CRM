import { describe, expect, it } from 'vitest';

import { openInTest } from '../../testing/page';
import { securityPage } from '../../testing/security';
import { MfaCoverageComponent } from './mfa-coverage.component';

const row = (id: string, over: object = {}) => ({ user_id: id, email: `${id}@example.com`, is_admin: false, roles: ['Sales'], factors: [] as string[], admin_missing_phishing_resistant: false, ...over });
const ANSWERS = {
  'mfa/coverage': [row('u1', { factors: ['totp', 'recovery'] }), row('u2'), row('u3', { is_admin: true, factors: ['totp'], admin_missing_phishing_resistant: true })],
  'mfa/coverage/summary': [{ role_id: 'r1', role: 'Sales', users: 3, with_totp: 2, without_mfa: 1 }, { role_id: null, role: null, users: 1, with_totp: 0, without_mfa: 1 }],
};

describe('two-step sign-in', () => {
  it('shows for each role how many are without a second step, with the way to them', async () => {
    securityPage(ANSWERS);
    const page = await openInTest(MfaCoverageComponent);
    expect(page.rows('step-roles')).toHaveLength(2);
    expect(page.find<HTMLAnchorElement>('[data-testid="step-roles"] tbody a').getAttribute('href')).toBe('/xrm/admin/security/mfa-coverage?role=r1&without=1');
    expect(page.page.querySelectorAll('[data-testid="step-roles"] tbody a')).toHaveLength(1);
  });

  it('says for each person what they have, and who should have a passkey', async () => {
    securityPage(ANSWERS);
    const page = await openInTest(MfaCoverageComponent);
    const rows = page.rows('step-people');
    expect(rows.find(text => text.includes('u1'))).toContain('roleForm.mfa.factor.totp');
    expect(rows.find(text => text.includes('u2'))).toContain('mfaCoverage.none');
    expect(rows.find(text => text.includes('u3'))).toContain('mfaCoverage.needsPasskey');
  });

  it('narrows the people by role and to those without', async () => {
    const { asked } = securityPage(ANSWERS);
    const page = await openInTest(MfaCoverageComponent, { role: 'r1', without: '1' });
    expect(asked.find(([path, query]) => path === 'mfa/coverage' && !!query)?.[1]).toMatchObject({ role_id: 'r1' });
    page.find<HTMLInputElement>('[data-without]').click();
    await page.settle();
    expect(page.navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { without: null } }));
  });
});
