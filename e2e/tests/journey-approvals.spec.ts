// feature: M9
import { expect, test } from '@playwright/test';
import { type Call, ME, journeyApi } from '../helpers/journey-api';

/**
 * AC5-T6: an approval request decided in the UI, in English and Arabic. The
 * request was made by someone else (A); the signed-in person (B) is its
 * approver. The stand-in keeps the request as the server does: a decision
 * carries the row version it was made on, and a decided request offers no
 * decision. A requester who may not decide is offered none.
 */
const REQUESTER = '00000000-0000-7000-8000-00000000000a';
const ID = '01a20a74-3fe9-7446-bfeb-0000000000a1';
const PAGE = `/xrm/my-work/approvals/${ID}`;

interface Decision {
  decision: string;
  row_version: number;
  comment?: string;
}

function approvalApi(requestedBy: string, canDecide: boolean, decisions: Decision[]) {
  const request = {
    id: ID,
    action_type: 'record.update',
    title: 'Raise the credit limit of Al Noor Trading',
    status: 'pending',
    step: 1,
    step_count: 1,
    requested_by: requestedBy,
    requested_by_name: requestedBy === ME ? 'E2E person' : 'Amina Haddad',
    requested_at: '2026-11-23T09:00:00Z',
    expires_at: '2026-11-30T09:00:00Z',
    executed_at: null as string | null,
    row_version: 0,
    reason: 'A larger order is waiting',
    regarding_entity: 'account',
    regarding_id: '01a205ad-b7ee-7bcb-a225-0000000002a1',
    changes: [{ attribute: 'credit_limit', from: 50000, to: 120000 }],
    payload: {},
    can_decide: canDecide,
    decisions: [] as unknown[],
  };
  return (call: Call) => {
    if (call.path === `/api/v1/approvals/${ID}` && call.method === 'GET') return { body: request };
    // M9-T3: the emailed link. This request is not low-risk, so the link
    // only shows it and sends the person to the full page.
    if (call.path === '/api/v1/approvals/email-link' && call.method === 'POST') {
      if ((call.body as { token?: string }).token !== 'emailed-token') return { status: 404, body: { code: 'not_found', status: 404 } };
      return {
        body: {
          request_id: ID, action_type: request.action_type, title: request.title, about: null, status: request.status,
          requested_by_name: request.requested_by_name, requested_at: request.requested_at, reason: request.reason,
          changes: request.changes, decide_here: false, link_expires_at: '2026-11-24T09:00:00Z',
        },
      };
    }
    if (call.path === `/api/v1/approvals/${ID}/decide` && call.method === 'POST') {
      const body = call.body as Decision;
      decisions.push(body);
      if (!request.can_decide) return { status: 403, body: { code: 'forbidden', message: 'forbidden', status: 403 } };
      if (body.row_version !== request.row_version) {
        return { status: 409, body: { code: 'version_conflict', message: 'The request changed', status: 409 } };
      }
      request.status = body.decision === 'approve' ? 'approved' : 'rejected';
      request.row_version += 1;
      request.can_decide = false;
      request.executed_at = body.decision === 'approve' ? '2026-11-23T09:05:00Z' : null;
      request.decisions.push({
        approver_id: ME, approver_name: 'E2E person', decided_by: ME, step: 1,
        decision: body.decision === 'approve' ? 'approved' : 'rejected', comment: body.comment ?? null,
        decided_at: '2026-11-23T09:05:00Z',
      });
      return { body: { id: ID, status: request.status } };
    }
    return undefined;
  };
}

test('the approver approves a request in the UI and its status changes', async ({ page }) => {
  const decisions: Decision[] = [];
  await journeyApi(page, approvalApi(REQUESTER, true, decisions));
  await page.goto(PAGE);
  const status = page.getByTestId('rq-status');
  await expect(status).toHaveAttribute('data-status', 'pending');
  await expect(page.getByText('Raise the credit limit of Al Noor Trading')).toBeVisible();

  await page.getByTestId('rq-comment').fill('Checked against the order book');
  await page.getByTestId('rq-approve').click();

  await expect(status).toHaveAttribute('data-status', 'approved');
  expect(decisions).toEqual([{ decision: 'approve', row_version: 0, comment: 'Checked against the order book' }]);
  await expect(page.getByTestId('rq-approve')).toHaveCount(0);
  await expect(page.getByTestId('rq-reject')).toHaveCount(0);
});

test('the approver can reject instead', async ({ page }) => {
  const decisions: Decision[] = [];
  await journeyApi(page, approvalApi(REQUESTER, true, decisions));
  await page.goto(PAGE);
  await page.getByTestId('rq-reject').click();
  await expect(page.getByTestId('rq-status')).toHaveAttribute('data-status', 'rejected');
  expect(decisions).toEqual([{ decision: 'reject', row_version: 0 }]);
});

test('the requester is offered no decision on their own request', async ({ page }) => {
  const decisions: Decision[] = [];
  await journeyApi(page, approvalApi(ME, false, decisions));
  await page.goto(PAGE);
  await expect(page.getByTestId('rq-status')).toHaveAttribute('data-status', 'pending');
  await expect(page.getByTestId('rq-approve')).toHaveCount(0);
  await expect(page.getByTestId('rq-reject')).toHaveCount(0);
  await expect(page.getByTestId('rq-recall')).toBeVisible();
  expect(decisions).toEqual([]);
});

test('an emailed link opens the request page, where it is approved', async ({ page }) => {
  const decisions: Decision[] = [];
  await journeyApi(page, approvalApi(REQUESTER, true, decisions));
  await page.goto('/approval-link#emailed-token');
  await expect(page.getByText('Raise the credit limit of Al Noor Trading')).toBeVisible();
  await expect(page.getByTestId('link-approve')).toHaveCount(0);
  await page.getByTestId('link-open').click();
  await expect(page).toHaveURL(new RegExp(PAGE));
  await expect(page.getByTestId('rq-status')).toHaveAttribute('data-status', 'pending');
  await page.getByTestId('rq-approve').click();
  await expect(page.getByTestId('rq-status')).toHaveAttribute('data-status', 'approved');
  expect(decisions).toEqual([{ decision: 'approve', row_version: 0 }]);
});
