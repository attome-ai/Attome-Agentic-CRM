import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router } from '@angular/router';
import { ScreenService, apiErrorOf } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { GraphCanvasComponent, checkConnection } from '@attome/xrm/canvas';
import { ExpressionEditorComponent } from '@attome/xrm/core/admin/expression-editor';
import { ApproversComponent } from '@attome/xrm/core/approvals';
import { FieldPickerComponent, FieldsPickerComponent, PrivilegePickerComponent, RecordPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { layoutStates, movesAsked, stateGraph } from './state-graph';
import { StateModelsComponent } from './state-models.component';
import type { HistoryChange, Move, StateModel } from './state-models.service';
import { staysOf, timeInStates } from './state-stays';
import { statesOf } from './state-words';

const move = (from_state: string, to_state: string, over: Partial<Move> = {}): Move => ({
  id: `${from_state}-${to_state}`, model_ref: 'm-1', from_state, to_state, name: `${from_state} to ${to_state}`, required_privilege: null, guard_expression: null,
  entry_actions: [], exit_actions: [], display_order: 10, row_version: 2, owner_layer: 'project', ...over,
});
const PLAN = { steps: [{ mode: 'any' as const, threshold: null, approvers: ['owner'], sla_minutes: null, on_timeout: 'escalate' as const, requires_step_up: true }] };
const APPROVED = move('sent', 'paid', {
  name: 'Pay', display_order: 20, approval_plan: PLAN, pending_state: 'checking', on_reject_state: 'sent', auto_condition: 'total == 0', guard_expression: 'total >= 0',
  exit_actions: ['email.send'], entry_actions: ['invoice.close'], required_privilege: 'billing.issue',
});
const SEND = move('draft', 'sent', { name: 'Send' });
const MODEL: StateModel = {
  id: 'm-1', entity_logicalname: 'invoice', name: 'Invoice states', state_field: 'status', initial_state: 'draft', is_active: true, row_version: 7, owner_layer: 'project',
  locked_states: [{ state: 'paid', editable: ['note'] }, { state: 'void', editable: [] }], reason_field: 'void_reason', reasons: [{ state: 'void', reasons: ['mistake'] }],
  transitions: [APPROVED, SEND], created_at: '2026-12-01T08:00:00Z', updated_at: '2026-12-01T08:00:00Z',
};
/** What every change of the model has to send along, whatever it changes. */
const WHOLE = {
  name: 'Invoice states', state_field: 'status', initial_state: 'draft', is_active: true, row_version: 7, locked_states: MODEL.locked_states, reason_field: 'void_reason', reasons: MODEL.reasons,
};
const field = (name: string, display_name: string, field_type: string, options: unknown = null) => ({ id: name, entity_id: 'e', name, display_name, field_type, options, is_required: false });
const SCHEMA = {
  name: 'Invoice', plural_name: 'Invoices', relationships: [], fields: [
    field('status', 'Status', 'choice', { choices: ['draft', 'sent', 'checking', 'paid', 'void'], option_labels: { draft: 'Draft', sent: 'Sent', checking: 'Being checked', paid: 'Paid', void: 'Void' } }),
    field('void_reason', 'Why void', 'choice', { choices: ['mistake', 'double'], option_labels: { mistake: 'A mistake', double: 'Written twice' } }),
    field('note', 'Note', 'text'),
  ],
};
const change = (changed_on: string, new_value: string | null, masked = false): HistoryChange => ({
  audit_id: changed_on, changed_on, operation: 'update', group_id: 'g', actor: 'user', fields: [{ field_name: 'status', masked, old_value: null, new_value }],
} as unknown as HistoryChange);

/** Presses a key while the picture has the focus. */
const press = (page: HTMLElement, key: string) => page.querySelector('[data-testid="graph-surface"]')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

describe('a state model as a picture (M8-T4)', () => {
  const MOVES = [move('new', 'open'), move('open', 'closed')];
  const edge = (from_node: string, to_node: string) => ({ from_node, from_port: 'out', to_node, to_port: 'in' });

  it('puts each state by its distance from the first one, those nothing leads to after the rest', () => {
    const at = layoutStates(['new', 'open', 'closed', 'lost'], MOVES, 'new');
    const x = (state: string) => at.get(state)!.x;
    expect(x('new')).toBeLessThan(x('open'));
    expect(x('open')).toBeLessThan(x('closed'));
    expect(x('closed')).toBeLessThan(x('lost'));
  });

  it('keeps the place somebody gave a state', () => {
    expect(stateGraph(['new', 'open'], MOVES, 'new', new Map([['open', { x: 5, y: 6 }]])).nodes[1].ports).toEqual({ x: 5, y: 6 });
  });

  it('knows a state that a move still names though the field offers it no longer', () => {
    expect(statesOf(['new'], { initial_state: 'new', transitions: [move('new', 'gone')] })).toEqual(['new', 'gone']);
  });

  it('says what a changed drawing asks for', () => {
    expect(movesAsked([edge('new', 'open'), edge('open', 'closed')], MOVES)).toEqual({ add: null, remove: [] });
    const asked = movesAsked([edge('new', 'open'), edge('closed', 'new')], MOVES);
    expect(asked.add).toEqual({ from: 'closed', to: 'new' });
    expect(asked.remove.map(one => one.id)).toEqual(['open-closed']);
  });
});

describe('how long a record was in a state', () => {
  const HOUR = 3_600_000;

  it('reads the stays from the history of the field, the latest first', () => {
    const stays = staysOf([change('2026-11-03T00:00:00Z', 'open'), change('2026-11-02T00:00:00Z', 'new'), change('2026-11-01T00:00:00Z', 'open')], 'status', Date.parse('2026-11-03T12:00:00Z'));
    expect(stays.map(stay => [stay.state, stay.to, stay.ms / HOUR])).toEqual([['open', null, 12], ['new', '2026-11-03T00:00:00Z', 24], ['open', '2026-11-02T00:00:00Z', 24]]);
    expect(timeInStates(stays)).toEqual([{ state: 'open', ms: 36 * HOUR }, { state: 'new', ms: 24 * HOUR }]);
  });

  it('ends a stay at a change it may not show, and starts none', () => {
    const stays = staysOf([change('2026-11-01T00:00:00Z', 'open'), change('2026-11-02T00:00:00Z', null, true)], 'status', Date.parse('2026-11-05T00:00:00Z'));
    expect(stays.map(stay => [stay.state, stay.ms / HOUR])).toEqual([['open', 24]]);
  });
});

describe('StateModelsComponent (M07)', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => { document.body.innerHTML = ''; });

  async function open(id?: string, tab?: string, over: Record<string, unknown> = {}) {
    const answers: Record<string, unknown> = {
      '/api/v1/admin/state-models': { items: [MODEL, { ...MODEL, id: 'm-2', entity_logicalname: 'lead', name: 'Lead states', initial_state: 'sent', is_active: false }] },
      '/api/v1/admin/state-models/m-1': MODEL,
      '/api/v1/actions': { items: [{ id: 'email.send', description: 'Sends an email.' }, { id: 'invoice.close', description: 'Closes the invoice.' }] },
      ...over,
    };
    const get = vi.fn((path: string, _query?: unknown) => {
      const answer = answers[path] ?? (path.startsWith('/api/v1/schema/') ? SCHEMA : path.endsWith('/record-types') ? { items: [] } : { items: [], fields: [], relationships: [] });
      return answer instanceof Function ? answer() : of(answer);
    });
    const api = {
      get, getAllPages: vi.fn((_: string) => of([])), post: vi.fn((..._: unknown[]) => of<unknown>(MODEL)),
      patch: vi.fn((..._: unknown[]) => of<unknown>(MODEL)), delete: vi.fn((..._: unknown[]) => of<unknown>(null)),
    };
    const confirm = vi.fn(async (_: { message: string }) => true);
    TestBed.configureTestingModule({ providers: [...pageProviders(api), { provide: DialogService, useValue: { confirm } }, { provide: ScreenService, useValue: { phone: () => false } }] });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(StateModelsComponent);
    fixture.componentRef.setInput('id', id);
    fixture.componentRef.setInput('tab', tab);
    const page: HTMLElement = fixture.nativeElement;
    document.body.append(page);
    const settle = async (): Promise<void> => { for (let i = 0; i < 2; i++) { await fixture.whenStable(); fixture.detectChanges(); } };
    await settle();
    const click = async (selector: string): Promise<void> => { document.querySelector<HTMLElement>(selector)!.click(); await settle(); };
    const type = async (selector: string, value: string): Promise<void> => {
      const box = page.querySelector<HTMLInputElement>(selector)!;
      box.value = value;
      box.dispatchEvent(new Event(box.tagName === 'SELECT' ? 'change' : 'input'));
      await settle();
    };
    const submit = async (form: string): Promise<void> => { page.querySelector(form)!.dispatchEvent(new Event('submit', { cancelable: true })); await settle(); };
    const part = <T>(kind: abstract new (...args: never[]) => T, at = 0): T => fixture.debugElement.queryAll(By.directive(kind as never))[at].componentInstance as T;
    const rows = (table: string): string[] => [...page.querySelectorAll(`[data-testid="${table}"] tbody tr`)].map(row => (row.textContent ?? '').replace(/\s+/g, ' ').trim());
    const said = (): string => page.querySelector('[role="alert"]')?.textContent?.trim() ?? '';
    return { api, confirm, fixture, navigate, page, click, type, submit, part, rows, said, settle };
  }

  it('lists the models by their record type, with every name in words', async () => {
    const { page, rows } = await open();
    const [first] = rows('state-models');
    for (const words of ['Invoice states', 'Status', 'Draft']) expect(first).toContain(words);
    expect(page.querySelector('[data-testid="state-models"] tbody a')?.getAttribute('href')).toBe('/xrm/admin/state-models?id=m-1');
    expect(page.textContent).not.toContain('stateModels.only');
  });

  it('names the kind of record a model is for, when one is for a single kind', async () => {
    const { rows } = await open(undefined, undefined, {
      '/api/v1/admin/state-models': { items: [{ ...MODEL, record_type: 'credit' }] },
      '/api/v1/invoice/record-types': { items: [{ code: 'credit', label_en: 'Credit note', is_default: false }] },
    });
    expect(rows('state-models')[0]).toContain('Credit note');
  });

  it('says so when a model is gone, and does not call a failure that', async () => {
    const gone = await open('m-9', undefined, { '/api/v1/admin/state-models/m-9': () => throwError(() => apiErrorOf(404, { error: 'not_found', message: 'x' }, null)) });
    expect(gone.page.textContent).toContain('stateModels.missing');
    TestBed.resetTestingModule();
    const failed = await open('m-9', undefined, { '/api/v1/admin/state-models/m-9': () => throwError(() => apiErrorOf(500, null, null)) });
    expect(failed.page.textContent).not.toContain('stateModels.missing');
    expect(failed.page.textContent).toContain('words for the error');
  });

  it('begins a model: the choice field brings its states, the first one is where records start', async () => {
    const { api, navigate, click, type, submit, part, settle } = await open(undefined, undefined, { '/api/v1/admin/state-models': { items: [] } });
    await click('[data-new]');
    await type('[data-model-name]', ' Invoice states ');
    part(TypePickerComponent).value.set('invoice');
    await settle();
    part(FieldPickerComponent).value.set('status');
    await settle();
    await submit('#model-form');
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/state-models', {
      name: 'Invoice states', state_field: 'status', initial_state: 'draft', is_active: true, reason_field: null, reasons: [], entity_logicalname: 'invoice', record_type: null,
    });
    expect(navigate).toHaveBeenCalledWith(['/xrm/admin/state-models'], { queryParams: { id: 'm-1' } });
  });

  // regression: the page left out what it did not show, and the server emptied it.
  it('sends the locks and the reasons along when a model only gets another name', async () => {
    const { api, click, type, submit } = await open('m-1');
    await click('[data-edit]');
    await type('[data-model-name]', 'Life of an invoice');
    await submit('#model-form');
    expect(api.patch).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/state-models/m-1', { ...WHOLE, name: 'Life of an invoice' });
  });

  it('takes the reasons away with the field that keeps them', async () => {
    const { api, click, submit, part, settle } = await open('m-1');
    await click('[data-edit]');
    part(FieldPickerComponent, 1).value.set(null);
    await settle();
    await submit('#model-form');
    expect(api.patch).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/state-models/m-1', { ...WHOLE, reason_field: null, reasons: [] });
  });

  it('says in words that a record type has a model already', async () => {
    const { api, click, submit, said } = await open('m-1');
    api.patch.mockReturnValue(throwError(() => apiErrorOf(409, { error: 'conflict', message: 'x' }, null)));
    await click('[data-edit]');
    await submit('#model-form');
    expect(said()).toBe('stateModels.form.taken');
    api.patch.mockReturnValue(throwError(() => apiErrorOf(409, { error: 'version_conflict', message: 'x' }, null)));
    await submit('#model-form');
    expect(said()).toBe('words for the error');
  });

  it('lists the moves in their order: who may, and what else they ask for', async () => {
    const { rows, page } = await open('m-1');
    const [send, pay] = rows('moves');
    expect(send).toContain('Send');
    expect(send).toContain('stateModels.move.everybody');
    for (const words of ['Pay', 'Sent', 'Paid', 'privileges.own.billing_issue']) expect(pay).toContain(words);
    expect([...page.querySelectorAll('[data-testid="moves"] tbody tr:nth-child(2) [data-also]')].map(one => one.getAttribute('data-also'))).toEqual(['approval', 'auto', 'when', 'runs']);
  });

  // regression: the page left out the approval and the automatic condition, and the server emptied them.
  it('sends all of a move along when only its name changes', async () => {
    const { api, click, type, submit } = await open('m-1');
    await click('[data-move="sent-paid"]');
    await type('[data-move-name]', 'Mark as paid');
    await submit('#move-form');
    expect(api.patch).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/state-models/m-1/transitions/sent-paid', {
      from_state: 'sent', to_state: 'paid', name: 'Mark as paid', required_privilege: 'billing.issue', guard_expression: 'total >= 0', approval_plan: PLAN, pending_state: 'checking', on_reject_state: null,
      auto_condition: 'total == 0', exit_actions: [], entry_actions: ['email.send', 'invoice.close'], display_order: 20, row_version: 2,
    });
  });

  it('adds a move that needs an approval, and asks for the state it waits in', async () => {
    const { api, click, type, submit, part, said, settle } = await open('m-1');
    await click('[data-new-move]');
    await type('[data-move-end="from"]', 'sent');
    await type('[data-move-end="to"]', 'sent');
    await type('[data-move-name]', 'Cancel');
    await submit('#move-form');
    expect(said()).toBe('stateModels.move.same');
    await type('[data-move-end="to"]', 'void');
    part(PrivilegePickerComponent).value.set('invoice.update');
    part(ExpressionEditorComponent).value.set('total > 0');
    await click('[data-move-approval]');
    await submit('#move-form');
    expect(said()).toBe('approvalPolicies.needsWho');
    part(ApproversComponent).tokens.set(['owner']);
    await settle();
    await submit('#move-form');
    expect(said()).toBe('stateModels.move.needsWaiting');
    expect(api.post).not.toHaveBeenCalled();
    await type('[data-move-waiting]', 'checking');
    await submit('#move-form');
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/state-models/m-1/transitions', {
      from_state: 'sent', to_state: 'void', name: 'Cancel', required_privilege: 'invoice.update', guard_expression: 'total > 0',
      approval_plan: { steps: [{ mode: 'any', threshold: null, approvers: ['owner'], sla_minutes: null, on_timeout: 'escalate' }] }, pending_state: 'checking', on_reject_state: null,
      auto_condition: null, exit_actions: [], entry_actions: [], display_order: 30,
    });
  });

  it('never offers to wait in the first state, nor in one of the two the move is between', async () => {
    const { page, click } = await open('m-1');
    await click('[data-move="sent-paid"]');
    expect([...page.querySelectorAll('[data-move-waiting] option')].map(one => one.getAttribute('value'))).toEqual(['', 'checking', 'void']);
  });

  it('asks before it deletes a move', async () => {
    const { api, confirm, click } = await open('m-1');
    confirm.mockResolvedValueOnce(false);
    await click('[data-testid="moves"] tbody tr:first-child [data-delete]');
    expect(api.delete).not.toHaveBeenCalled();
    await click('[data-testid="moves"] tbody tr:first-child [data-delete]');
    expect(api.delete).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/state-models/m-1/transitions/draft-sent');
  });

  describe('the picture', () => {
    const wire = (page: HTMLElement, from: string, to: string, settle: () => Promise<void>) => {
      page.querySelector(`[data-node="${from}"] [data-testid="graph-port-out"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
      return settle().then(() => {
        page.querySelector(`[data-node="${to}"] [data-testid="graph-port-in"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
        return settle();
      });
    };

    it('shows the states by name and the moves on their lines, never a code', async () => {
      const { page } = await open('m-1');
      expect([...page.querySelectorAll('[data-testid="graph-node"]')].map(card => card.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['Draft▸', 'Sent', 'Being checked', 'Paid', 'Void']);
      expect([...page.querySelectorAll('[data-testid="graph-wire-name"]')].map(name => name.textContent)).toEqual(['Pay', 'Send']);
      expect(page.querySelector('[data-testid="graph-note"], [data-testid="graph-save"]')).toBeNull();
    });

    it('opens the form for a line that was drawn, also one that leads back', async () => {
      const { page, settle, part } = await open('m-1');
      await wire(page, 'paid', 'draft', settle);
      expect(page.querySelector<HTMLSelectElement>('[data-move-end="from"]')!.value).toBe('paid');
      expect(page.querySelector<HTMLSelectElement>('[data-move-end="to"]')!.value).toBe('draft');
      // The line waits for the move; a flow's own diagram would refuse it.
      const canvas = part(GraphCanvasComponent);
      expect(canvas.stack().doc().edges).toHaveLength(2);
      expect(checkConnection(canvas.doc(), canvas.kinds(), { node: 'paid', port: 'out' }, { node: 'draft', port: 'in' })?.key).toBe('graphCanvas.refuse.cycle');
    });

    it('opens a move by the name on its line', async () => {
      const { page, click } = await open('m-1');
      await click('[data-testid="graph-wire-name"]');
      expect(page.querySelector<HTMLInputElement>('[data-move-name]')!.value).toBe('Pay');
    });

    it('asks before a line is deleted, and draws it again when it stays', async () => {
      const { api, confirm, page, part, settle } = await open('m-1');
      const canvas = part(GraphCanvasComponent);
      confirm.mockResolvedValueOnce(false);
      canvas.selectEdge(1, new Event('click'));
      press(page, 'Delete');
      await settle();
      expect(confirm).toHaveBeenCalledOnce();
      expect(api.delete).not.toHaveBeenCalled();
      expect(canvas.stack().doc().edges).toHaveLength(2);
    });

    it('keeps where somebody puts a state, without asking the server anything', async () => {
      const { api, page, part, settle } = await open('m-1');
      const canvas = part(GraphCanvasComponent);
      canvas.selectNode('sent');
      press(page, 'ArrowDown');
      await settle();
      const at = canvas.stack().doc().nodes.find(node => node.id === 'sent')!.ports;
      expect(JSON.parse(localStorage.getItem('attome.stateModelLayout.m-1')!).sent).toEqual({ x: at.x, y: at.y });
      for (const write of [api.post, api.patch, api.delete]) expect(write).not.toHaveBeenCalled();
    });
  });

  it('shows what stays open in each state and the reasons it asks for', async () => {
    const { rows } = await open('m-1', 'states');
    const all = rows('states');
    expect(all).toHaveLength(5);
    expect(all[0]).toContain('stateModels.state.first');
    expect(all[0]).toContain('stateModels.state.all');
    expect(all[3]).toContain('stateModels.state.onlyThese Note');
    expect(all[4]).toContain('stateModels.state.nothing');
    expect(all[4]).toContain('A mistake');
  });

  it('locks a state except for some fields, and keeps the rules of the others', async () => {
    const { api, click, submit, part, settle } = await open('m-1', 'states');
    await click('[data-change="sent"]');
    await click('[data-state-lock]');
    part(FieldsPickerComponent).names.set(['note']);
    await settle();
    await click('[data-state-ask]');
    await click('[data-reason="double"]');
    await submit('#state-form');
    expect(api.patch).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/state-models/m-1', {
      ...WHOLE, locked_states: [...MODEL.locked_states!, { state: 'sent', editable: ['note'] }], reasons: [...MODEL.reasons!, { state: 'sent', reasons: ['double'] }],
    });
  });

  it('opens a state again, and asks for no reason without one to choose', async () => {
    const { api, click, submit, said } = await open('m-1', 'states');
    await click('[data-change="void"]');
    await click('[data-reason="mistake"]');
    await submit('#state-form');
    expect(said()).toBe('stateModels.state.needsReason');
    await click('[data-state-ask]');
    await click('[data-state-lock]');
    await submit('#state-form');
    expect(api.patch).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/state-models/m-1', { ...WHOLE, locked_states: [MODEL.locked_states![0]], reasons: [] });
  });

  it('takes free words as reasons when the field has no choices, also one still in the box', async () => {
    const { api, click, type, submit } = await open('m-1', 'states', { '/api/v1/admin/state-models/m-1': { ...MODEL, reason_field: 'note', reasons: [] } });
    await click('[data-change="void"]');
    await click('[data-state-ask]');
    await type('[data-new-reason]', 'Written twice');
    await click('[data-add-reason]');
    await type('[data-new-reason]', ' Wrong customer ');
    await submit('#state-form');
    expect((api.patch.mock.calls[0][1] as { reasons: unknown }).reasons).toEqual([{ state: 'void', reasons: ['Written twice', 'Wrong customer'] }]);
  });

  it('does not ask for reasons before the model has a field for them', async () => {
    const { page, click } = await open('m-1', 'states', { '/api/v1/admin/state-models/m-1': { ...MODEL, reason_field: null, reasons: [] } });
    await click('[data-change="void"]');
    expect(page.querySelector<HTMLInputElement>('[data-state-ask]')!.disabled).toBe(true);
    expect(page.textContent).toContain('stateModels.state.askFirst');
  });

  it('counts how long a record was in each state, and says when older changes are left out', async () => {
    const { api, page, rows, part, settle } = await open('m-1', 'time', {
      '/api/v1/invoice/r-1/history': { items: [change('2026-12-02T08:00:00Z', 'sent'), change('2026-12-01T08:00:00Z', 'draft')], next_cursor: 'more' },
    });
    expect(page.textContent).toContain('stateModels.time.startText');
    part(RecordPickerComponent).value.set('r-1');
    await settle();
    expect(api.get).toHaveBeenCalledWith('/api/v1/invoice/r-1/history', { field: 'status', page_size: '200' });
    const [sent, draft] = rows('stays');
    expect(sent).toContain('Sent');
    expect(sent).toContain('stateModels.time.now');
    expect(draft).toContain('1 day');
    expect(page.querySelector('[data-total="draft"]')?.textContent).toContain('1 day');
    expect(page.querySelector('[data-cut]')).not.toBeNull();
  });

  describe('a model that came with an app', () => {
    const SHIPPED = { ...MODEL, owner_layer: 'platform', transitions: [{ ...APPROVED, owner_layer: 'platform' }, SEND] };

    it('stays as it is, but can be given moves of ones own', async () => {
      const { page } = await open('m-1', undefined, { '/api/v1/admin/state-models/m-1': SHIPPED });
      expect(page.querySelector('[data-edit], [data-delete-model]')).toBeNull();
      expect(page.querySelector('[data-new-move]')).not.toBeNull();
      expect(page.querySelector('[data-testid="move-more-sent-paid"]')).toBeNull();
      expect(page.querySelector('[data-testid="move-more-draft-sent"]')).not.toBeNull();
    });

    it('shows its moves without letting them change', async () => {
      const { api, page, click, submit, part, said, settle } = await open('m-1', undefined, { '/api/v1/admin/state-models/m-1': SHIPPED });
      await click('[data-move="sent-paid"]');
      expect(page.querySelector<HTMLFieldSetElement>('#move-form fieldset')!.disabled).toBe(true);
      expect(page.querySelector('[data-move-save]')).toBeNull();
      await submit('#move-form');
      const canvas = part(GraphCanvasComponent);
      canvas.selectEdge(0, new Event('click'));
      press(page, 'Delete');
      await settle();
      expect(said()).toContain('stateModels.move.shipped');
      expect(api.patch).not.toHaveBeenCalled();
      expect(api.delete).not.toHaveBeenCalled();
    });

    it('offers no change to its states', async () => {
      const { page } = await open('m-1', 'states', { '/api/v1/admin/state-models/m-1': SHIPPED });
      expect(page.querySelector('[data-testid="states"] [data-change]')).toBeNull();
    });
  });
});
