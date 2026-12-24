import { throwError } from 'rxjs';
import { apiErrorOf } from '@attome/base';
import { RecordPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { FlowTemplatesComponent } from './flow-templates.component';

const GRAPH = { nodes: [{ id: 'n1', type: 'module_step', config: { config: { design_id: '{{mail}}' } } }], edges: [] };
const ROOT = '/api/v1/';
const LIST = 'admin/model/flow_template';

async function open(more: Record<string, unknown> = {}) {
  const page = adminPage(ROOT, {
    [LIST]: { items: [{ id: 't1', name: 'big_orders', state: 'published' }, { id: 't2', name: 'draft_only', state: 'draft' }] },
    [`${LIST}/t1`]: { doc: { description_en: 'Approve large orders.', parameters: [{ name: 'kind', type: 'entity', label_en: 'Record type' }, { name: 'mail', type: 'text', label_en: 'Email' }], graph: GRAPH } },
    'workflow/definitions': [{ id: 'f1', name: 'Lead approval' }],
    [`post ${LIST}/t1/instantiate`]: { graph: { nodes: [], edges: [] }, issues: [] },
    'post workflow/definitions': { id: 'f9' }, 'post workflow/definitions/f9/versions': { id: 'v1', definition_id: 'f9' },
    ...more,
  });
  return { ...page, ...await openInTest(FlowTemplatesComponent, {}) };
}
type Page = Awaited<ReturnType<typeof open>>;

async function fill(page: Page) {
  await page.press('[data-template="t1"]');
  page.part(TypePickerComponent, 'form').value.set('lead');
  page.part(RecordPickerComponent, 'form').value.set('d-1');
  await page.settle();
}

describe('FlowTemplatesComponent (M6-T4)', () => {
  it('shows the templates in use by name, with what they do', async () => {
    const page = await open();
    expect(page.text('[data-testid="flow-templates"]')).toMatch(/Big orders.*Approve large orders\./);
    expect(page.text('[data-testid="flow-templates"]')).not.toMatch(/raft|big_orders/);
    expect(page.has('[data-testid="template-search"]')).toBe(false);
  });

  it('asks by name for what the template needs, then opens the new flow in the designer', async () => {
    const page = await open();
    await fill(page);
    expect(page.find<HTMLInputElement>('[data-testid="flow-name"]')?.value).toBe('Big orders');
    await page.type('[data-testid="flow-name"]', 'Orders over 5,000');
    expect(page.find<HTMLInputElement>('[data-testid="flow-code"]')?.value).toBe('orders_over_5_000');
    await page.submit('form');
    expect(page.sent).toEqual([
      ['post', `${LIST}/t1/instantiate`, { args: { kind: 'lead', mail: 'd-1' } }],
      ['post', 'workflow/definitions', { logicalname: 'orders_over_5_000', name: 'Orders over 5,000' }],
      ['post', 'workflow/definitions/f9/versions', { graph: { nodes: [], edges: [] } }],
    ]);
    expect(page.navigate).toHaveBeenLastCalledWith(['/xrm/admin/workflow/definitions', 'f9', 'versions', 'v1', 'design']);
  });

  // negative: nothing is sent while something is missing.
  it('says beside the field what is missing', async () => {
    const page = await open();
    await page.press('[data-template="t1"]');
    await page.submit('form');
    expect(page.sent).toEqual([]);
    expect(page.page.querySelectorAll('.field-error')).toHaveLength(2);
  });

  it('puts what the server does not take beside its field', async () => {
    const page = await open({ [`post ${LIST}/t1/instantiate`]: { graph: null, issues: [{ path: '/args/kind', code: 'invalid', message: '`kind` is not a valid entity' }] } });
    await fill(page);
    await page.submit('form');
    expect(page.text('.field-error')).toContain('flowTemplates.unfit');
    expect(page.page.textContent).not.toContain('not a valid entity');
    expect(page.sent).toHaveLength(1);
  });

  it('says that the name is taken', async () => {
    const page = await open({ 'post workflow/definitions': throwError(() => apiErrorOf(409, { error: 'conflict', message: 'a workflow with this logicalname already exists' }, null)) });
    await fill(page);
    await page.submit('form');
    expect(page.text('[data-failed]')).toContain('flowTemplates.taken');
  });

  // regression: a flow whose first version failed was made and then forgotten.
  it('opens the flow itself when its first version could not be made', async () => {
    const page = await open({ 'post workflow/definitions/f9/versions': throwError(() => apiErrorOf(500, null, null)) });
    await fill(page);
    await page.submit('form');
    expect(page.navigate).toHaveBeenLastCalledWith(['/xrm/entity/workflow_definition/form'], { queryParams: { id: 'f9' } });
  });

  it('keeps the newest version of a flow as a template', async () => {
    const page = await open({
      'workflow/definitions/f1': { id: 'f1', versions: [{ id: 'v1', version_number: 1 }, { id: 'v2', version_number: 2 }] },
      'workflow/definitions/f1/versions/v2': { id: 'v2', graph: GRAPH },
    });
    await page.press('[data-act="keep"]');
    await page.type('[data-testid="from-flow"]', 'f1', 'change');
    await page.type('[data-testid="template-name"]', 'طلبات كبيرة');
    await page.submit('form');
    expect(page.sent).toEqual([]);
    expect(page.has('.field-error')).toBe(true);
    await page.type('[data-testid="template-name"]', 'Large orders');
    await page.submit('form');
    const [[, path, body], [, publish]] = page.sent;
    expect(path).toMatch(/flow_template\/[0-9a-f-]{36}\/commands$/);
    expect(publish).toBe(path.replace('commands', 'publish'));
    expect(body).toMatchObject({ name: 'large_orders', commands: [{ path: '/description_en', value: 'Large orders' }, { path: '/parameters' }, { path: '/graph', value: GRAPH }] });
    expect(page.text('[data-done]')).toContain('flowTemplates.kept');
  });
});
