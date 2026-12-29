import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { CommandRegistry, LangService, ScreenService } from '@attome/base';
import type { ApiError } from '@attome/base';
import { AccessService } from '@attome/xrm/core/access/data';
import { EntityRouteRegistry, stepsOf } from '@attome/xrm/core/entity/data';
import type { ActedRecord, EntityRouteOverride, RecordAction } from '@attome/xrm/core/entity/data';
import { Observable, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testChoice, testField } from '../../../../testing/list';
import { recordProviders } from '../../../../testing/record';
import { EngineFormBase, type XrmFormTabDef } from '../xrm-form.base';
import { XrmBaseFormComponent } from './xrm-base-form.component';
import { XrmTabDirective } from './xrm-tab.directive';

const FIELDS = [testField('name', 'text', { display_name: 'Name' }), testChoice('status', ['draft', 'sent'])];

/** A document with a name and a state. */
@Component({
  selector: 'xrm-test-document-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, XrmBaseFormComponent, XrmTabDirective],
  template: `
    <xrm-base-form [form]="this" [formGroup]="form()" idPrefix="document">
      <ng-template xrmTab="main"><input id="name" formControlName="name" data-testid="name-input" /></ng-template>
    </xrm-base-form>
  `,
})
class TestDocumentFormComponent extends EngineFormBase {
  protected override defineTabs(): XrmFormTabDef[] {
    return [{ id: 'main', label: 'Main', icon: 'las la-list-alt' }];
  }
}

const isDraft = (values: Record<string, unknown>): boolean => (values['status'] ?? 'draft') === 'draft';

function action(key: string, more: Partial<RecordAction> = {}): RecordAction {
  return { key, labelKey: `documentActions.${key}`, icon: 'las la-star', place: 'button', fits: () => true, run: () => Promise.resolve(null), ...more };
}

/** A document's way, with the receipt that is made of it at the end. */
const WITH_RECEIPT: EntityRouteOverride = {
  recordSteps: () => stepsOf('status', 'draft', 'sent'),
  becomes: { entity: 'receipt', via: 'document_ref', stepKey: 'documentActions.received' },
};

interface Setting {
  phone?: boolean;
  also?: EntityRouteOverride;
  id?: string | null;
  data?: Record<string, unknown>;
  rights?: string[];
  answers?: Record<string, (body?: unknown) => Observable<unknown>>;
}

async function openDocument(actions: RecordAction[], { id = 'r1', data = {}, rights = [], answers = {}, also = {}, phone = false }: Setting = {}) {
  const record = recordProviders({ entity: 'document', name: 'Document', fields: FIELDS, data: { name: 'Alpha', status: 'draft', ...data } }, answers);
  TestBed.configureTestingModule({
    imports: [TestDocumentFormComponent],
    providers: [
      ...record.providers,
      { provide: AccessService, useValue: { ready: () => of(true), hasPrivilege: (right: string) => rights.includes(right) } },
      { provide: ScreenService, useValue: { phone: signal(phone) } },
    ],
  });
  TestBed.inject(EntityRouteRegistry).register('document', { ...also, recordActions: () => Promise.resolve(() => actions) });
  const fixture = TestBed.createComponent(TestDocumentFormComponent);
  fixture.componentRef.setInput('name', 'document');
  fixture.componentRef.setInput('id', id);
  const el = fixture.nativeElement as HTMLElement;
  document.body.append(el);
  const settle = async () => {
    for (let turn = 0; turn < 4; turn++) { await Promise.resolve(); fixture.detectChanges(); await fixture.whenStable(); }
  };
  await settle();
  const part = <T extends HTMLElement = HTMLElement>(name: string) => el.querySelector<T>(`[data-testid="${name}"]`);
  const button = (key: string) => el.querySelector<HTMLButtonElement>(`[data-action="${key}"]`);
  return {
    fixture, el, part, button, settle, asked: record.asked, sent: record.sent, patch: record.patch,
    /** The buttons in the head of the page, from the first to the last. */
    head: () => [...el.querySelectorAll<HTMLButtonElement>('.page-actions [data-action], .page-actions [data-testid^="entity-edit"]')]
      .filter(one => !one.closest('[role="menu"]')).map(one => one.dataset['action'] ?? one.dataset['testid']),
    press: async (key: string) => { button(key)!.click(); await settle(); },
    type: async (value: string) => {
      const input = part<HTMLInputElement>('name-input')!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      await settle();
    },
    says: () => part('record-outcome')?.textContent?.replace(/\s+/g, ' ').trim(),
  };
}

describe('what can be done with a record', () => {
  afterEach(() => { document.body.replaceChildren(); });

  it('stands in its place: one coloured button, others beside "Edit", the rest in the menu', async () => {
    const page = await openDocument([action('send', { place: 'main' }), action('link'), action('split', { place: 'menu', danger: true })]);
    expect(page.head()).toEqual(['link', 'entity-edit', 'send']);
    expect(page.button('send')!.className).toBe('btn-primary');
    expect(page.button('link')!.className).toBe('btn');
    expect(page.button('split')!.getAttribute('role')).toBe('menuitem');
    expect(page.button('split')!.classList).toContain('danger');
  });

  it('leaves two buttons on a phone; what else can be done is in the menu', async () => {
    const more = [action('link'), action('print'), action('split', { place: 'menu' })];
    const inMenu = (page: Awaited<ReturnType<typeof openDocument>>) => [...page.el.querySelectorAll<HTMLElement>('[role="menuitem"][data-action]')].map(one => one.dataset['action']);
    const sent = await openDocument([action('send', { place: 'main' }), ...more], { phone: true });
    expect(sent.head()).toEqual(['entity-edit', 'send']);
    expect(inMenu(sent)).toEqual(['link', 'print', 'split']);
    TestBed.resetTestingModule();
    const other = await openDocument(more, { phone: true });
    expect(other.head()).toEqual(['link', 'entity-edit']);
    expect(inMenu(other)).toEqual(['print', 'split']);
  });

  it('is there only while it fits the record, and only for people who may do it', async () => {
    const offered = [
      action('send', { place: 'main', needs: 'document.update', fits: isDraft }),
      action('order', { place: 'main', needs: 'order.create', fits: values => !isDraft(values) }),
      action('link', { needs: 'document.share' }),
    ];
    const draft = await openDocument(offered, { rights: ['document.update', 'order.create'] });
    expect([draft.button('send'), draft.button('order'), draft.button('link')].map(Boolean)).toEqual([true, false, false]);
    TestBed.resetTestingModule();
    const sent = await openDocument(offered, { data: { status: 'sent' }, rights: ['document.update', 'order.create'] });
    expect([sent.button('send'), sent.button('order'), sent.button('link')].map(Boolean)).toEqual([false, true, false]);
  });

  describe('something else is made of the record at the end of its way', () => {
    const receive = action('receive', { place: 'main', madeKey: 'documentActions.openReceipt' });
    const steps = (page: Awaited<ReturnType<typeof openDocument>>) =>
      [...page.el.querySelectorAll<HTMLElement>('[data-testid="record-steps"] li')].map(step => `${step.dataset['step']} ${step.textContent?.trim()}`);
    const receipts = (...records: unknown[]) => ({ 'post /api/v1/query/execute': () => of({ data: { records, total: records.length }, metadata: {} }) });

    it('is the last step, and is not asked for before the record has come that far', async () => {
      const page = await openDocument([receive], { also: WITH_RECEIPT, answers: receipts({ id: 'n1' }) });
      expect(steps(page)).toEqual(['now Draft', 'ahead Sent', 'ahead documentActions.received']);
      expect(page.sent).toEqual([]);
      expect(page.button('receive')!.textContent?.trim()).toBe('documentActions.receive');
    });

    it('is still to come while there is none', async () => {
      const page = await openDocument([receive], { data: { status: 'sent' }, also: WITH_RECEIPT, answers: receipts() });
      expect(page.sent).toEqual([['/api/v1/query/execute', expect.objectContaining({ entity: 'receipt', page_size: 1, filters: [{ field: 'document_ref', op: 'eq', value: 'r1' }] })]]);
      expect(steps(page)).toEqual(['done Draft', 'now Sent', 'ahead documentActions.received']);
      expect(page.button('receive')!.textContent?.trim()).toBe('documentActions.receive');
    });

    it('is reached once it is there, and the button opens it', async () => {
      const page = await openDocument([receive], { data: { status: 'sent' }, also: WITH_RECEIPT, answers: receipts({ id: 'n1' }) });
      expect(steps(page)).toEqual(['done Draft', 'done Sent', 'now documentActions.received']);
      expect(page.button('receive')!.textContent?.trim()).toBe('documentActions.openReceipt');
    });
  });

  it('is not offered for a record that is switched off', async () => {
    const page = await openDocument([action('send', { place: 'main' })], { data: { is_active: false } });
    expect(page.button('send')).toBeNull();
  });

  it('waits while somebody types, except for what saves first', async () => {
    const page = await openDocument([action('issue', { place: 'main', savesFirst: true }), action('link')]);
    page.part('entity-edit')!.click();
    await page.settle();
    expect(page.head()).toEqual(['entity-edit-cancel', 'entity-edit-submit', 'issue']);
    // There is one coloured button on a page.
    expect(page.part('entity-edit-submit')!.className).toBe('btn');
    expect(page.button('issue')!.className).toBe('btn-primary');
  });

  it('saves what is typed, then acts on the record as it is now', async () => {
    const run = vi.fn((_record: ActedRecord) => Promise.resolve(null));
    const page = await openDocument([action('issue', { place: 'main', savesFirst: true, run })]);
    page.part('entity-edit')!.click();
    await page.settle();
    await page.type('Beta');
    await page.press('issue');
    expect(page.patch.mock.calls.map(call => call[1])).toEqual([{ name: 'Beta' }]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0]).toMatchObject({ id: 'r1', version: 2, values: { name: 'Beta', status: 'draft' } });
  });

  it('acts on a new record under the id it got', async () => {
    const run = vi.fn((_record: ActedRecord) => Promise.resolve(null));
    const made = () => of({ id: 'r9', entity_id: 'e1', data: { id: 'r9', name: 'Beta', status: 'draft' }, row_version: 1, created_at: '', updated_at: '' });
    const page = await openDocument([action('issue', { place: 'main', savesFirst: true, run })], {
      id: null, answers: { 'post /api/v1/document': made, '/api/v1/document/r9': made },
    });
    expect(page.button('issue')).not.toBeNull();
    await page.type('Beta');
    await page.press('issue');
    expect(run.mock.calls.map(([record]) => [record.id, record.version])).toEqual([['r9', 1]]);
  });

  it('does nothing when the record cannot be saved', async () => {
    const run = vi.fn(() => Promise.resolve(null));
    const refused: ApiError = { kind: 'validation', status: 422, message: 'The name is taken.' };
    const page = await openDocument([action('issue', { place: 'main', savesFirst: true, run })], {
      id: null, answers: { 'post /api/v1/document': () => throwError(() => refused) },
    });
    await page.type('Beta');
    await page.press('issue');
    expect(run).not.toHaveBeenCalled();
    expect(page.el.textContent).toContain('words for the error');
    expect(page.button('issue')!.disabled).toBe(false);
  });

  it('says what came of it, with the address it made, and shows the record afresh', async () => {
    const page = await openDocument([action('send', { place: 'main', run: () => Promise.resolve({ text: 'Sent.', link: 'https://shop.example/quote/abc' }) })]);
    const before = page.asked.filter(path => path === '/api/v1/document/r1').length;
    await page.press('send');
    expect(page.says()).toContain('Sent.');
    expect(page.part('record-outcome')!.dataset['tone']).toBe('good');
    expect(page.part('record-outcome')!.querySelector('a')?.getAttribute('href')).toBe('https://shop.example/quote/abc');
    expect(page.part('record-outcome')!.querySelector('base-copy')).not.toBeNull();
    // Once for the action, once for the page.
    expect(page.asked.filter(path => path === '/api/v1/document/r1').length - before).toBe(2);
  });

  it('opens the record it made', async () => {
    const page = await openDocument([action('order', { place: 'main', run: () => Promise.resolve({ open: { entity: 'order', id: 'o7' } }) })]);
    const go = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await page.press('order');
    expect(go).toHaveBeenCalledWith(['/xrm', 'entity', 'order', 'form'], { queryParams: { id: 'o7' } });
    expect(page.says()).toBeUndefined();
  });

  it('is silent when the person thought better of it', async () => {
    const page = await openDocument([action('send', { place: 'main' })]);
    await page.press('send');
    expect(page.says()).toBeUndefined();
    expect(page.button('send')!.disabled).toBe(false);
  });

  it('says why it was refused', async () => {
    const refused: ApiError = { kind: 'validation', status: 422, message: 'This quote has no lines yet.' };
    const page = await openDocument([action('send', { place: 'main', run: () => Promise.reject(refused as unknown as Error) })]);
    const errorText = vi.spyOn(TestBed.inject(LangService), 'errorText');
    await page.press('send');
    expect(page.says()).toBe('words for the error');
    expect(errorText).toHaveBeenCalledWith(refused);
    expect(page.part('record-outcome')!.getAttribute('role')).toBe('alert');
  });

  it('does one thing at a time', async () => {
    let done: (() => void) | undefined;
    const run = vi.fn(() => new Promise<null>(resolve => { done = () => resolve(null); }));
    const page = await openDocument([action('send', { place: 'main', run }), action('link')]);
    await page.press('send');
    expect([page.button('send')!.disabled, page.button('link')!.disabled]).toEqual([true, true]);
    page.button('link')!.click();
    done!();
    await page.settle();
    expect(run).toHaveBeenCalledTimes(1);
    expect([page.button('send')!.disabled, page.button('link')!.disabled]).toEqual([false, false]);
  });

  it('can be found in the search, as long as it can be done', async () => {
    const page = await openDocument([action('send', { place: 'main', fits: isDraft })]);
    const found = () => TestBed.inject(CommandRegistry).commands().filter(command => command.id.startsWith('record.')).map(command => command.labelKey);
    expect(found()).toContain('documentActions.send');
    page.fixture.destroy();
    expect(found()).toEqual([]);
  });
});
