import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { AmountComponent } from '@attome/base/ui';
import type { EntitySchema } from '@attome/xrm';
import { AccessService } from '@attome/xrm/core/access/data';
import { EntityRouteRegistry, EntityService, RECORD_PAGE } from '@attome/xrm/core/entity/data';
import type { LineAnswer, LineRecord, LineRules, LineRulesFactory, RecordValues, SaveStep } from '@attome/xrm/core/entity/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { NEVER, Observable, Subject, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { testField, testLink } from '../../../testing/list';
import { openInTest } from '../../../testing/page';
import { pageProviders } from '../../../testing/page-providers';
import { testRecordPage } from '../../../testing/record-page';
import { LineTableComponent } from './line-table.component';

const LIST = { entity: 'quote_line', via: 'quote_ref', fields: ['product_ref', 'quantity', 'unit_price', 'line_total'], editable: true, totals: ['grand_total'] };
const SCHEMA = { allowed_actions: [], fields: [
  testLink('quote_ref', 'quote'), testLink('product_ref', 'product'), testField('quantity', 'number', { is_required: true }),
  testField('unit_price', 'currency', { is_required: true }), testField('line_total', 'currency'),
] } as unknown as EntitySchema;
const LINES = [
  { id: 'l1', row_version: 3, product_ref: 'p1', 'product_ref.sku': 'PT-1', quantity: 2, unit_price: 100, line_total: 200 },
  { id: 'l2', row_version: 1, product_ref: 'p2', 'product_ref.sku': null, quantity: null, unit_price: 50, line_total: 0 },
];
const product = (line: RecordValues) => Number(line['quantity'] ?? 0) * Number(line['unit_price'] ?? 0);

describe('the lines of a document', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] }); });
  afterEach(() => { vi.useRealTimers(); });

  async function open(given: { lines?: object[]; isNew?: boolean; closed?: string; list?: object; may?: (key: string) => boolean; rules?: Partial<LineRules>; rulesOf?: LineRulesFactory; save?: (steps: SaveStep[]) => Observable<unknown> } = {}) {
    const asked: RecordValues[] = [];
    const saved: SaveStep[][] = [];
    const reads: object[] = [];
    const server = { lines: given.lines ?? LINES };
    const post = (path: string, body: { spec?: object }) => {
      if (path !== '/api/v1/query/run') return NEVER;
      reads.push(body.spec!);
      return of({ items: server.lines, next_cursor: null });
    };
    const saveTogether = (steps: SaveStep[]) => {
      saved.push(steps);
      return given.save?.(steps) ?? of({ results: steps.map(step => ({ ref: step.ref, status: 200, body: { id: step.id ?? `new-${step.ref}`, row_version: 9, data: step.body ?? {} } })) });
    };
    const page = testRecordPage({ currency: 'SAR', grand_total: 250 } as RecordValues, { fields: [testField('grand_total', 'currency')], isNew: given.isNew });
    TestBed.configureTestingModule({ providers: [
      ...pageProviders({ post }),
      { provide: RECORD_PAGE, useValue: () => page },
      { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: given.may ?? (() => true) } },
      { provide: EntityService, useValue: { getSchema: () => of(SCHEMA), list: () => of({ data: [] }), saveTogether } },
    ] });
    TestBed.inject(EntityRouteRegistry).register('quote_line', { lines: () => ({
      closed: signal(given.closed ?? null), beside: { product_ref: 'sku' }, begins: { quantity: 1 }, workedOut: ['line_total'],
      workOut: line => ({ line_total: product(line) }),
      totals: all => [{ field: 'grand_total', label: 'total', amount: all.reduce((sum, line) => sum + Number(line['line_total'] ?? 0), 0) }],
      known: {
        field: 'product_ref', fills: ['unit_price'], also: ['quantity'], about: signal('SAR'),
        ask: line => { asked.push(line); return of(line['product_ref'] === 'p9' ? { values: {}, missing: { unit_price: 'no_price' } } : { values: { unit_price: 70 } }); },
      },
      ...given.rules,
    }) });
    const at = await openInTest(LineTableComponent, { list: { ...LIST, ...given.list }, recordId: given.isNew ? null : 'q1', name: 'Lines', rulesOf: given.rulesOf ?? null });
    // Remarks stand between the lines.
    const row = (n: number) => `[data-key="${at.page.querySelectorAll('tr[data-key]')[n - 1]?.getAttribute('data-key')}"]`;
    const cells = (n: number) => [...at.find(row(n)).children].map(cell => (cell.textContent ?? '').replace(/\s+/g, ' ').trim());
    const pause = async () => { vi.advanceTimersByTime(300); await at.settle(); };
    const choose = async (n: number, value: string) => { at.part(RecordPickerComponent, `${row(n)} [data-field="product_ref"]`).value.set(value); await at.settle(); await pause(); };
    const box = (n: number, field: string) => `${row(n)} [data-field="${field}"] input`;
    return { ...at, given: page, server, asked, saved, reads, row, cells, box, choose, pause, table: at.fixture.componentInstance };
  }

  it('shows them to be read, with what they come to', async () => {
    const page = await open();
    expect([page.cells(1).slice(0, 5), page.cells(2).slice(0, 5)]).toEqual([['1', 'name of p1 PT-1', '2', '100.00', '200.00'], ['2', 'name of p2', '—', '50.00', '0.00']]);
    expect(page.text('[data-total="grand_total"]')).toBe('SAR 250.00');
    expect(page.has('[data-testid="lines"] input')).toBe(false);
    expect(page.reads).toMatchObject([{ entity: 'quote_line', where: { all: [{ field: 'quote_ref', value: 'q1' }] }, select: [...LIST.fields, 'product_ref.sku', 'row_version'] }]);
  });

  it('marks what a phone leaves out of a line: an empty value, while nobody types', async () => {
    const page = await open();
    const empty = () => [...page.page.querySelectorAll('.line-empty')].map(cell => `${cell.parentElement!.querySelector('.line-no')!.textContent} ${cell.getAttribute('data-field')}`);
    expect(empty()).toEqual(['2 quantity']);
    expect(page.find('[data-testid="lines"]').hasAttribute('data-read')).toBe(true);
    page.given.edit();
    await page.settle();
    expect(empty()).toEqual([]);
    expect(page.find('[data-testid="lines"]').hasAttribute('data-read')).toBe(false);
  });

  it('says that there are none yet', async () => {
    const page = await open({ lines: [] });
    expect(page.text('[data-testid="lines-none"]')).toBe('xrmLines.none');
    expect(page.has('[data-testid="line-totals"]')).toBe(false);
  });

  it('starts a new line, asks for its price and adds everything up while somebody types', async () => {
    const page = await open();
    expect(page.table.canAdd()).toBe(true);
    page.table.add();
    await page.settle();
    expect(page.page.querySelectorAll('tr[data-key]')).toHaveLength(3);
    expect(document.activeElement?.closest('tr')).toBe(page.find(page.row(3)));
    await page.choose(3, 'p3');
    expect(page.asked).toMatchObject([{ product_ref: 'p3', quantity: 1 }]);
    expect(page.text(`${page.row(3)} [data-field="line_total"]`)).toBe('70.00');
    // There is an empty one for the next.
    expect(page.page.querySelectorAll('tr[data-key]')).toHaveLength(4);
    await page.type(page.box(3, 'quantity'), '3');
    expect(page.text('[data-total="grand_total"]')).toBe('SAR 410.00');
    expect(page.given.part().changed()).toBe(true);
  });

  it('keeps a price that somebody typed, whatever the price list says', async () => {
    const page = await open({ isNew: true, lines: [] });
    await page.choose(1, 'p3');
    await page.type(page.box(1, 'unit_price'), '65');
    await page.type(page.box(1, 'quantity'), '10');
    await page.pause();
    expect(page.part(AmountComponent, `${page.row(1)} [data-field="unit_price"]`).value()).toBe(65);
    // Another product is another price.
    await page.choose(1, 'p4');
    expect(page.part(AmountComponent, `${page.row(1)} [data-field="unit_price"]`).value()).toBe(70);
  });

  it('saves what changed with the record, all in one', async () => {
    const page = await open();
    page.table.add();
    await page.settle();
    await page.type(page.box(1, 'quantity'), '4');
    await page.press(`${page.row(2)} [data-remove]`);
    await page.choose(2, 'p3');
    expect(page.given.part().fits()).toBe(true);
    const done = vi.fn();
    page.given.part().save('q1').subscribe({ complete: done });
    expect(done).toHaveBeenCalled();
    expect(page.saved).toMatchObject([[
      { method: 'delete', id: 'l2', if_match: 1 },
      { method: 'update', id: 'l1', if_match: 3, body: { quantity: 4 } },
      { method: 'create', body: { quote_ref: 'q1', product_ref: 'p3', quantity: 1, unit_price: 70, unit_price_currency: 'SAR' } },
    ]]);
    // What the server works out is not sent.
    expect(page.saved[0].some(step => 'line_total' in (step.body ?? {}))).toBe(false);
    expect(page.given.part().changed()).toBe(false);
  });

  // regression: a quantity changed right before Save went with the price for the quantity before.
  it('waits for a price that is on its way, and saves the line with that one', async () => {
    const prices: Subject<LineAnswer>[] = [];
    const page = await open({ isNew: true, lines: [], rules: { known: {
      field: 'product_ref', fills: ['unit_price'], also: ['quantity'], about: signal('SAR'),
      ask: () => { prices.push(new Subject<LineAnswer>()); return prices.at(-1)!; },
    } } });
    const answer = (price: number) => { const one = prices.at(-1)!; one.next({ values: { unit_price: price } }); one.complete(); };
    const saved = () => page.saved.flat().map(step => step.body);
    await page.choose(1, 'p3');
    // Nothing is missing while the server is still being asked.
    expect(page.given.part().fits()).toBe(true);
    answer(100);
    await page.type(page.box(1, 'quantity'), '50');
    const done = vi.fn();
    page.given.part().save('q1').subscribe({ complete: done });
    expect(saved()).toEqual([]);
    // Yet another quantity asks again, and that answer counts.
    await page.type(page.box(1, 'quantity'), '100');
    await page.pause();
    expect(saved()).toEqual([]);
    answer(80);
    expect(done).toHaveBeenCalledOnce();
    expect(saved()).toMatchObject([{ product_ref: 'p3', quantity: 100, unit_price: 80 }]);
  });

  it('leaves the price to the server when nobody could say what it is', async () => {
    let fails = false;
    const page = await open({ isNew: true, lines: [], rules: { known: {
      field: 'product_ref', fills: ['unit_price'], also: ['quantity'], about: signal('SAR'),
      ask: () => fails ? throwError(() => new Error('offline')) : of({ values: { unit_price: 100 } }),
    } } });
    await page.choose(1, 'p3');
    fails = true;
    await page.type(page.box(1, 'quantity'), '50');
    await page.pause();
    expect(page.part(AmountComponent, `${page.row(1)} [data-field="unit_price"]`).value()).toBeNull();
    expect(page.given.part().fits()).toBe(true);
    page.given.part().save('q1').subscribe();
    expect(page.saved[0][0].body).toEqual({ quote_ref: 'q1', product_ref: 'p3', quantity: 50 });
    // Whoever empties it has to say what it is.
    await page.choose(2, 'p4');
    await page.type(page.box(2, 'unit_price'), '9');
    await page.type(page.box(2, 'unit_price'), '');
    expect(page.given.part().fits()).toBe(false);
  });

  // regression: the currency of a draft and one of its lines were never saved together, however often somebody tried.
  it('sends a line again that the server changed itself, and says so where somebody else did', async () => {
    const outdated = { error: 'version_conflict', message: 'Changed.', current_version: 4 };
    const save = (steps: SaveStep[]) => of({ results: steps.map(step => step.if_match === 4
      ? { ref: step.ref, status: 200, body: { id: step.id, row_version: 5, data: step.body } }
      : { ref: step.ref, status: 409, error: outdated }) });
    for (const [quantity, versions] of [[2, [3, 4]], [7, [3]]] as const) {
      TestBed.resetTestingModule();
      const page = await open({ save });
      page.given.edit();
      await page.settle();
      await page.type(page.box(1, 'unit_price'), '12');
      page.server.lines = [{ ...LINES[0], row_version: 4, quantity }, LINES[1]];
      const [done, failed] = [vi.fn(), vi.fn()];
      page.given.part().save('q1').subscribe({ complete: done, error: failed });
      await page.settle();
      expect(page.saved.map(steps => steps[0].if_match)).toEqual(versions);
      expect([done, failed].map(one => one.mock.calls.length)).toEqual(versions.length === 2 ? [1, 0] : [0, 1]);
    }
  });

  it('keeps what is typed while the lines are on their way', async () => {
    const answers: (() => void)[] = [];
    const page = await open({ save: steps => new Observable(answer => {
      answers.push(() => {
        answer.next({ results: steps.map(step => ({ ref: step.ref, status: 200, body: { id: step.id, row_version: 4, data: step.body } })) });
        answer.complete();
      });
    }) });
    page.given.edit();
    await page.settle();
    await page.type(page.box(1, 'quantity'), '4');
    page.given.part().save('q1').subscribe();
    await page.type(page.box(1, 'quantity'), '5');
    await page.press(`${page.row(2)} [data-remove]`);
    answers[0]();
    await page.settle();
    expect(page.part(AmountComponent, `${page.row(1)} [data-field="quantity"]`).value()).toBe(5);
    expect(page.given.part().changed()).toBe(true);
    page.given.part().save('q1').subscribe();
    expect(page.saved.map(steps => steps.map(({ method, id, if_match, body }) => [method, id, if_match, body?.['quantity']]))).toEqual([
      [['update', 'l1', 3, 4]], [['delete', 'l2', 1, undefined], ['update', 'l1', 4, 5]],
    ]);
  });

  it('shows the totals it worked out until the server has added the document up', async () => {
    const page = await open();
    page.given.edit();
    await page.settle();
    await page.type(page.box(1, 'quantity'), '4');
    page.server.lines = [{ ...LINES[0], quantity: 4, line_total: 400 }, LINES[1]];
    page.given.part().save('q1').subscribe();
    page.given.stop();
    await page.settle();
    expect(page.text('[data-total="grand_total"]')).toBe('SAR 400.00');
    vi.advanceTimersByTime(1_600);
    expect(page.given.refresh).toHaveBeenCalledTimes(1);
    page.given.savedValues.set({ currency: 'SAR', grand_total: 401 });
    page.given.version.set(2);
    await page.settle();
    expect(page.text('[data-total="grand_total"]')).toBe('SAR 401.00');
    vi.advanceTimersByTime(20_000);
    expect(page.given.refresh).toHaveBeenCalledTimes(1);
  });

  it('says what the server refused at the line it is about', async () => {
    const refusal = { error: 'validation_error', message: 'No price.', details: [{ field: 'unit_price', code: 'no_price', message: 'No price.' }] };
    const page = await open({ save: steps => of({ results: steps.map((step, at) => at ? { ref: step.ref, status: 424 } : { ref: step.ref, status: 422, error: refusal }) }) });
    page.given.edit();
    await page.settle();
    await page.type(page.box(1, 'quantity'), '4');
    const failed = vi.fn();
    page.given.part().save('q1').subscribe({ error: failed });
    await page.settle();
    expect(failed).toHaveBeenCalled();
    expect(page.text('.line-notes [role="alert"]')).toContain('No price.');
    expect(page.find(page.box(1, 'unit_price')).getAttribute('aria-invalid')).toBe('true');
    expect(page.given.part().changed()).toBe(true);
  });

  // regression: a box without a number was saved with the number the line had before, and stored lines nobody touched were held to rules made after them.
  it('refuses a box that holds no number, and leaves lines alone that nobody touched', async () => {
    const page = await open();
    page.given.edit();
    await page.settle();
    // The second stored line has no quantity, which is required.
    expect(page.given.part().fits()).toBe(true);
    await page.type(page.box(1, 'quantity'), 'two');
    expect(page.given.part().fits()).toBe(false);
    await page.settle();
    expect(page.page.querySelectorAll('.line-notes')).toHaveLength(1);
    expect(page.text('.line-notes')).toContain('xrmLines.noNumber');
    await page.type(page.box(2, 'unit_price'), '60');
    expect(page.given.part().fits()).toBe(false);
    await page.settle();
    expect([...page.page.querySelectorAll('.line-notes')].map(note => note.textContent?.trim())).toEqual([
      expect.stringContaining('xrmLines.noNumber'), expect.stringContaining('xrmForm.fieldError.'),
    ]);
  });

  it('says that no price list has the product, and refuses the line only when it is saved', async () => {
    const page = await open({ isNew: true, lines: [] });
    await page.choose(1, 'p9');
    expect(page.text('.line-notes .hint')).toContain('unit_price');
    expect(page.has('.line-notes [role="alert"]')).toBe(false);
    expect(page.given.part().fits()).toBe(false);
    await page.settle();
    expect(page.has('.line-notes [role="alert"]')).toBe(true);
    await page.type(page.box(1, 'unit_price'), '12');
    expect(page.has('.line-notes')).toBe(false);
    expect(page.given.part().fits()).toBe(true);
  });

  it('puts everything back', async () => {
    const page = await open();
    page.table.add();
    await page.settle();
    await page.choose(3, 'p3');
    await page.press(`${page.row(1)} [data-remove]`);
    page.given.part().undo();
    page.given.stop();
    await page.settle();
    expect(page.given.part().changed()).toBe(false);
    expect(page.rows('lines')).toHaveLength(2);
  });

  it('goes to the same place in the next line with Enter', async () => {
    const page = await open();
    page.given.edit();
    await page.settle();
    const box = page.find(page.box(1, 'quantity'));
    box.focus();
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(page.find(page.box(2, 'quantity')));
  });

  it('stays closed once the document is no draft, and says why to whoever wants to change it', async () => {
    const page = await open({ closed: 'xrmLines.quoteClosed' });
    expect(page.table.canAdd()).toBe(false);
    expect(page.has('[data-testid="lines-closed"]')).toBe(false);
    page.given.edit();
    await page.settle();
    expect(page.text('[data-testid="lines-closed"]')).toBe('xrmLines.quoteClosed');
    expect(page.has('[data-testid="lines"] input')).toBe(false);
  });

  it('offers no change to somebody who may only read, and no removing without that right', async () => {
    const reading = await open({ list: { editable: undefined } });
    expect([reading.table.canAdd(), reading.has('[data-change]'), reading.has('[data-open]')]).toEqual([false, false, true]);
    TestBed.resetTestingModule();
    const page = await open({ may: key => key !== 'quote_line.delete' });
    expect([page.has('[data-change]'), page.has('[data-remove]')]).toEqual([true, false]);
    page.given.edit();
    await page.settle();
    await page.choose(3, 'p3');
    // A line that is not stored yet can always be taken away.
    expect(page.page.querySelectorAll('[data-remove]')).toHaveLength(1);
  });

  describe('that are stored all together', () => {
    const STORED: LineRecord[] = [
      { id: 'l1', values: { product_ref: 'p1', quantity: 2, unit_price: 100, line_total: 200 } },
      { id: 'l2', values: { product_ref: 'p2', quantity: 1, unit_price: 50, line_total: 50 } },
    ];

    async function openWhole(save = (lines: readonly LineRecord[]): Observable<LineRecord[]> => of(lines.map((line, at) => ({ ...line, id: line.id ?? `new-${at}` })))) {
      // What belongs to all of them: here, that everything costs half.
      const half = signal(false);
      const whole = {
        changed: half.asReadonly(), fits: vi.fn(() => true), read: vi.fn((_: string) => of(STORED)), undo: vi.fn(() => half.set(false)),
        save: vi.fn((_document: string, lines: readonly LineRecord[], _version: number | null) => save(lines)),
      };
      const page = await open({ rulesOf: () => ({
        closed: signal(null), workedOut: ['line_total'], workOut: line => ({ line_total: product(line) / (half() ? 2 : 1) }), totals: () => [], whole,
        // Of the first product there is only ever one.
        columns: { quantity: { counts: line => line['product_ref'] !== 'p1' } },
      }) });
      const change = async () => { page.given.edit(); await page.settle(); };
      return { ...page, whole, half, change };
    }

    it('reads and stores them as they stand on the screen, for the version it knows', async () => {
      const page = await openWhole();
      expect(page.whole.read).toHaveBeenCalledWith('q1');
      expect(page.reads).toEqual([]);
      expect(page.cells(2).slice(0, 5)).toEqual(['2', 'name of p2', '1', '50.00', '50.00']);
      // They are no records with a page of their own.
      expect([page.has('[data-open]'), page.has('[data-change]')]).toEqual([false, true]);
      await page.change();
      await page.press(`${page.row(1)} [data-remove]`);
      await page.type(page.box(1, 'quantity'), '3');
      await page.choose(2, 'p3');
      page.given.part().save('q1').subscribe();
      await page.settle();
      expect(page.whole.save.mock.calls).toEqual([['q1', [
        { id: 'l2', values: { product_ref: 'p2', quantity: 3, unit_price: 50, line_total: 50 } }, { id: null, values: { product_ref: 'p3' } },
      ], 1]]);
      expect(page.given.part().changed()).toBe(false);
      expect(page.saved).toEqual([]);
    });

    it('keeps what is typed while they are on their way, and a line somebody else added', async () => {
      const answer = new Subject<LineRecord[]>();
      const page = await openWhole(() => answer);
      await page.change();
      await page.type(page.box(2, 'quantity'), '3');
      await page.choose(3, 'p3');
      page.given.part().save('q1').subscribe();
      await page.type(page.box(2, 'quantity'), '4');
      answer.next([...STORED.slice(0, 1), { id: 'l2', values: { ...STORED[1].values, quantity: 3 } }, { id: 'l3', values: { product_ref: 'p3', unit_price: 70 } }, { id: 'l4', values: { product_ref: 'p4', unit_price: 9 } }]);
      answer.complete();
      await page.settle();
      expect(page.given.part().changed()).toBe(true);
      page.whole.save.mockClear();
      page.given.part().save('q1').subscribe();
      expect(page.whole.save.mock.calls[0][1].map(({ id, values }) => [id, values['quantity']])).toEqual([['l1', 2], ['l2', 4], ['l3', undefined], ['l4', undefined]]);
    });

    it('works every line out again when something changes that belongs to all of them', async () => {
      const page = await openWhole();
      await page.change();
      page.half.set(true);
      await page.settle();
      expect([1, 2].map(n => page.text(`${page.row(n)} [data-field="line_total"]`))).toEqual(['100.00', '25.00']);
      expect(page.given.part().changed()).toBe(true);
      page.given.part().undo();
      await page.settle();
      expect(page.text(`${page.row(1)} [data-field="line_total"]`)).toBe('200.00');
      expect(page.given.part().changed()).toBe(false);
    });

    it('shows a refusal at the line it names', async () => {
      const refusal = apiErrorOf(422, { error: 'validation_error', message: 'x', details: [{ field: 'lines[1].product_ref', code: 'invalid', message: 'Not on the list.' }] }, null);
      const page = await openWhole(() => throwError(() => refusal));
      await page.change();
      await page.type(page.box(2, 'unit_price'), '60');
      const failed = vi.fn();
      page.given.part().save('q1').subscribe({ error: failed });
      await page.settle();
      expect(failed).toHaveBeenCalled();
      expect(page.find(page.box(2, 'product_ref')).getAttribute('aria-invalid')).toBe('true');
      expect(page.find(page.box(1, 'product_ref')).getAttribute('aria-invalid')).toBeNull();
      expect(page.text('.line-notes [role="alert"]')).toContain('Not on the list.');
    });

    it('has no box where a column says nothing about a line', async () => {
      const page = await openWhole();
      await page.change();
      expect([page.has(page.box(1, 'quantity')), page.has(page.box(2, 'quantity'))]).toEqual([false, true]);
      expect(page.text(`${page.row(1)} [data-field="quantity"]`)).toBe('2');
    });
  });
});
