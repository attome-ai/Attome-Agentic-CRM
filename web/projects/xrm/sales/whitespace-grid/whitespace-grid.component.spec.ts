import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { describe, expect, it } from 'vitest';
import { type AdminPageOptions, adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { type WhitespaceCell, WhitespaceGridComponent, cellKey, pivot } from './whitespace-grid.component';

const cell = (id: string, product: string, department: string, status: string, value: number | null = null): WhitespaceCell => ({
  id, product_ref: product, department, status, estimated_value: value, row_version: 2,
});

async function open(records: WhitespaceCell[], options: AdminPageOptions = {}) {
  const kit = adminPage('/api/v1/', { 'post query/execute': { data: { records } } }, options);
  const page = await openInTest(WhitespaceGridComponent, { recordId: 'plan-1' });
  const saved = () => kit.sent.filter(([, path]) => path !== 'query/execute');
  return { ...kit, ...page, saved };
}

describe('account plan whitespace (D27-T2)', () => {
  it('pivots products by departments and sums what is open', () => {
    const grid = pivot([cell('1', 'p2', 'Finance', 'owned'), cell('2', 'p1', 'HR', 'opportunity', 1000), cell('3', 'p1', ' Finance ', 'opportunity', 500), cell('4', 'p2', 'HR', 'competitor')]);
    expect(grid.products).toEqual(['p2', 'p1']);
    expect(grid.departments).toEqual(['Finance', 'HR']);
    expect(grid.cells.get(cellKey('p1', 'Finance'))?.status).toBe('opportunity');
    expect(grid.open_value).toBe(1500);
  });

  it('changes where a product stands, at the version that was read', async () => {
    const page = await open([cell('w1', 'p1', 'HR', 'owned')]);
    expect(page.text('[data-product="p1"] th')).toBe('name of p1');
    expect(page.find('[data-product="p1"] td').getAttribute('data-tone')).toBe('good');
    await page.type('[data-product="p1"] select', 'competitor', 'change');
    expect(page.saved()).toEqual([['patch', 'account_whitespace/w1', { status: 'competitor' }, 2]]);
  });

  // regression: it asked for more rows at once than the server gives, and never showed anything but an error.
  it('asks for no more rows at once than the server gives', async () => {
    const page = await open([cell('w1', 'p1', 'HR', 'owned')]);
    const asked = page.sent.filter(([, path]) => path === 'query/execute').map(([, , body]) => body as { page_size: number; filters: unknown[] });
    expect(asked.length).toBeGreaterThan(0);
    for (const { page_size, filters } of asked) {
      expect(page_size).toBeLessThanOrEqual(200);
      expect(filters).toEqual([{ field: 'account_plan_ref', op: 'eq', value: 'plan-1' }]);
    }
  });

  // regression: a plan without any product had no way to add the first one.
  it('starts an empty plan with a product and a department', async () => {
    const page = await open([]);
    expect(page.text('base-message')).toContain('needBoth');
    page.part(RecordPickerComponent, '.filter-bar').chosen.emit({ value: 'p1', label: 'Payroll' });
    await page.settle();
    expect(page.text('base-message')).toContain('needDepartment');
    page.find<HTMLInputElement>('[data-testid="ws-add-department"]').value = ' HR ';
    await page.submit('form');
    await page.type('[data-product="p1"] select', 'opportunity', 'change');
    expect(page.saved()).toEqual([['post', 'account_whitespace', { account_plan_ref: 'plan-1', product_ref: 'p1', department: 'HR', status: 'opportunity' }]]);
  });

  it('only shows it to whoever may not change it', async () => {
    const page = await open([cell('w1', 'p1', 'HR', 'owned')], { holds: () => false });
    expect(page.find<HTMLSelectElement>('select').disabled).toBe(true);
    expect(page.has('[data-testid="ws-add-department"]')).toBe(false);
  });
});
