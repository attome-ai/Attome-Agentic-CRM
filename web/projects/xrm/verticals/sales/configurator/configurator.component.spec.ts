import { TestBed } from '@angular/core/testing';
import { EntityService } from '@attome/xrm/core/entity/data';
import { type Observable, Subject, of, switchMap, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../../testing/page';
import { pageProviders } from '../../../testing/page-providers';
import { ConfiguratorComponent, type CpqProblem, listTotal } from './configurator.component';

interface Group { id: string; name: string; min?: number; max?: number; options: readonly (readonly [product: string, suggested?: boolean])[] }

const LAPTOP: Group = { id: 'g1', name: 'Laptop', min: 1, max: 1, options: [['p14', true], ['p16']] };
const EXTRAS: Group = { id: 'g2', name: 'Extras', max: 2, options: [['dock'], ['bag']] };
const PRICES: Record<string, string> = { kit: '100', p14: '1000', p16: '1400', dock: '250', bag: '40' };

interface Given {
  bundles?: Record<string, readonly Group[]>;
  /** The price lists; null where the prices cannot be read. */
  prices?: Record<string, Record<string, string> | null>;
  /** The options of these bundles come only when this says so. */
  late?: Record<string, Observable<void>>;
  check?: (body: { chosen: string[] }) => Observable<unknown>;
  at?: { bundleId?: string | null; priceListId?: string | null };
}

const record = (id: string, data: Record<string, unknown>, lookups: Record<string, { name: string }> = {}) =>
  ({ id, entity_id: '', created_at: '', updated_at: '', row_version: 1, data, lookups });
const problem = (more: Partial<CpqProblem>): CpqProblem =>
  ({ code: 'rule_failed', group_id: null, option_id: null, other_option_id: null, rule_id: null, min: null, max: null, chosen: null, message: null, ...more });

async function open({ bundles = { kit: [LAPTOP, EXTRAS] }, prices = { pl: PRICES }, late = {}, check, at = {} }: Given = {}) {
  const page = (data: unknown[]) => of({ data, meta: { total: data.length, limit: 1000, offset: 0 } });
  const all = Object.entries(bundles).flatMap(([bundle, groups]) => groups.map(group => ({ ...group, bundle })));
  const list = (entity: string, { filters }: { filters?: { value: string | string[] }[] }) => {
    if (entity === 'price_list') return page(Object.keys(prices).map(id => record(id, { name: `List ${id}`, currency: 'SAR' })));
    const of_ = filters?.[0].value;
    if (entity === 'product_option_group') {
      const found = page(all.filter(group => !of_ || group.bundle === of_).map(group => record(group.id, {
        bundle_product_ref: group.bundle, name: group.name, min_choices: group.min ?? 0, max_choices: group.max ?? null,
      }, { bundle_product_ref: { name: `Bundle ${group.bundle}` } })));
      const wait = late[String(of_)];
      return wait ? wait.pipe(switchMap(() => found)) : found;
    }
    return page(all.filter(group => of_?.includes(group.id)).flatMap(group => group.options.map(([product, suggested = false]) =>
      record(`${group.id}-${product}`, { group_ref: group.id, product_ref: product, is_default: suggested }, { product_ref: { name: `Product ${product}` } }))));
  };
  /** The products whose prices were asked for, a list for each request. */
  const asked: string[][] = [];
  const get = (path: string, query: { product: string }) => {
    if (!path.includes('/price-lists/')) return of([]);
    const [on, products] = [prices[path.split('/')[5]], query.product.split(',')];
    asked.push(products);
    return on ? of({ items: products.filter(id => id in on).map(id => ({ product_id: id, name: `Product ${id}`, name_ar: null, list_price: on[id] })) })
      : throwError(() => ({ kind: 'internal', message: 'x' }));
  };
  const post = vi.fn((_: string, body: { chosen: string[] }) => check?.(body) ?? of({ valid: true, problems: [] }));
  TestBed.configureTestingModule({ providers: [
    ...pageProviders({ get, post }),
    { provide: EntityService, useValue: { list, getSchema: () => of({ fields: [], allowed_actions: ['create'] }) } },
  ] });
  const opened = await openInTest(ConfiguratorComponent, { bundleId: 'kit', priceListId: 'pl', ...at });
  return {
    ...opened, asked, post,
    total: () => opened.text('[data-total]'),
    chosen: () => [...opened.page.querySelectorAll<HTMLInputElement>('[data-option]')].filter(option => option.checked).map(option => option.dataset['option']),
    questions: () => [...opened.page.querySelectorAll<HTMLElement>('[data-question]')].map(question => question.dataset['question']),
  };
}

describe('ConfiguratorComponent (F1-T3)', () => {
  it('asks each option group as a question with its defaults chosen', async () => {
    const at = await open();
    expect(at.questions()).toEqual(['g1', 'g2']);
    expect(at.chosen()).toEqual(['p14']);
    expect(at.find<HTMLInputElement>('[data-option="p14"]').type).toBe('radio');
    expect(at.post.mock.calls).toEqual([['/api/v1/sales/cpq/validate', { bundle_product_id: 'kit', chosen: ['p14'] }]]);
    expect(at.text('[data-tone="good"]')).toBe('configurator.fits');
  });

  it('updates the live price as choices change', async () => {
    const at = await open();
    expect(at.total()).toMatch(/1,100/);
    await at.press('[data-option="dock"]');
    expect(at.total()).toMatch(/1,350/);
    await at.press('[data-option="p16"]');
    expect(at.total()).toMatch(/1,750/);
    expect(at.post.mock.lastCall?.[1].chosen).toEqual(['dock', 'p16']);
  });

  // regression: only the first 200 products of the price list were read, and the total left out every other price.
  it('asks for the prices of its own products, however many there are', async () => {
    const parts = Array.from({ length: 230 }, (_, i) => `part-${i}`);
    const at = await open({
      bundles: { kit: [{ id: 'g', name: 'Parts', options: parts.map(id => [id, true] as const) }] },
      prices: { pl: { kit: '100', ...Object.fromEntries(parts.map(id => [id, '2'])) } },
    });
    expect(at.asked.map(products => products.length)).toEqual([100, 100, 31]);
    expect(at.asked.flat()).toEqual(['kit', ...parts]);
    expect(at.total()).toMatch(/560/);
    expect(at.has('[data-testid="cfg-unpriced"]')).toBe(false);
  });

  // regression: the total was too low, and nothing said so.
  it('names what is not on the price list', async () => {
    const at = await open({ prices: { pl: { kit: '100', p14: '1000' } } });
    expect(at.has('[data-testid="cfg-unpriced"]')).toBe(false);
    await at.press('[data-option="dock"]');
    expect(at.total()).toMatch(/1,100/);
    expect(at.text('[data-testid="cfg-unpriced"]')).toBe('configurator.unpriced Product dock');
  });

  it('shows no total without a price list', async () => {
    const at = await open({ at: { priceListId: null } });
    expect(at.asked).toEqual([]);
    expect(at.total()).toBe('—');
    expect(at.text('[data-question="g1"]')).toContain('Product p14');
    expect(at.has('[data-testid="cfg-unpriced"]')).toBe(false);
  });

  it('keeps what was chosen when another price list is looked at', async () => {
    const at = await open({ prices: { pl: PRICES, vip: { ...PRICES, p16: '1200' } } });
    await at.press('[data-option="p16"]');
    await at.give({ priceListId: 'vip' });
    expect(at.chosen()).toEqual(['p16']);
    expect(at.total()).toMatch(/1,300/);
  });

  it('does not offer a bundle without its prices when those could not be read', async () => {
    const at = await open({ prices: { pl: null, vip: PRICES } });
    expect(at.has('fieldset')).toBe(false);
    expect(at.text('[data-testid="message-error"]')).toContain('words for the error');
    // Another list may well be readable.
    await at.give({ priceListId: 'vip' });
    expect(at.total()).toMatch(/1,100/);
  });

  // regression: the answer about an earlier choice came after the one about the last, and stayed.
  it('keeps to the last choice when an earlier answer comes late', async () => {
    const answers: Subject<unknown>[] = [];
    const at = await open({ check: () => { const answer = new Subject<unknown>(); answers.push(answer); return answer; } });
    await at.press('[data-option="dock"]');
    await at.press('[data-option="p16"]');
    expect(answers.length).toBe(3);
    answers[2].next({ valid: true, problems: [] });
    answers[0].next({ valid: false, problems: [problem({ message: 'Too late.' })] });
    await at.settle();
    expect(at.has('[data-problem]')).toBe(false);
    expect(at.has('[data-tone="good"]')).toBe(true);
  });

  // regression: as above, with the options of the bundle that was looked at before.
  it('shows the bundle in the address, not one whose options come late', async () => {
    const kit = new Subject<void>();
    const at = await open({ bundles: { kit: [LAPTOP], desk: [EXTRAS] }, late: { kit } });
    expect(at.questions()).toEqual([]);
    await at.give({ bundleId: 'desk' });
    expect(at.questions()).toEqual(['g2']);
    kit.next();
    await at.settle();
    expect(at.questions()).toEqual(['g2']);
  });

  // regression: whoever chose one of an optional group could not take it back.
  it('lets an optional single choice be left open again', async () => {
    const at = await open({ bundles: { kit: [{ ...EXTRAS, max: 1 }] } });
    expect(at.text('.hint')).toContain('configurator.pickOneOrNone');
    await at.press('[data-option="dock"]');
    await at.press('[data-option="bag"]');
    expect(at.chosen()).toEqual(['bag']);
    await at.press('[data-option="bag"]');
    expect(at.chosen()).toEqual([]);
  });

  it('says how many may be chosen', async () => {
    const asks = async (min: number, max?: number) => {
      TestBed.resetTestingModule();
      return (await open({ bundles: { kit: [{ ...EXTRAS, min, max }] } })).text('.hint').split(' ')[0];
    };
    expect(await asks(1, 1)).toBe('configurator.pickOne');
    expect(await asks(0)).toBe('configurator.pickAny');
    expect(await asks(0, 2)).toBe('configurator.pickUpTo');
    expect(await asks(2, 2)).toBe('configurator.pickExactly');
    expect(await asks(1, 2)).toBe('configurator.pickBetween');
  });

  it('counts a product that two groups offer once', async () => {
    const at = await open({ bundles: { kit: [{ ...EXTRAS, id: 'a' }, { ...EXTRAS, id: 'b' }] } });
    await at.press('[data-question="b"] [data-option="dock"]');
    expect(at.total()).toMatch(/350/);
    expect(at.page.querySelectorAll('.cfg-lines li').length).toBe(2);
  });

  it('explains each problem the server finds', async () => {
    const problems = [
      problem({ code: 'missing_required', option_id: 'dock', other_option_id: 'p16' }),
      problem({ rule_id: 'r1', message: 'The dock fits only the 16-inch laptop.' }),
    ];
    const at = await open({ check: () => of({ valid: false, problems }) });
    const [missing, rule] = [...at.page.querySelectorAll('[data-problem]')].map(one => one.textContent?.trim());
    expect(missing).toMatch(/^configurator\.problem\.missing_required .*Product dock Product p16/);
    expect(rule).toBe('The dock fits only the 16-inch laptop.');
    expect(at.has('[data-tone="good"]')).toBe(false);
  });

  it('totals the bundle and the chosen options', () => {
    const options = [
      { productId: 'a', name: 'A', nameAr: null, listPrice: 10 },
      { productId: 'b', name: 'B', nameAr: null, listPrice: null },
    ];
    expect(listTotal(5, options, new Set(['a', 'b']))).toBe(15);
    expect(listTotal(null, options, new Set())).toBe(0);
  });

  // regression: opened from its own address the page showed only "List price".
  it('asks for a bundle first, and puts the choice in the address', async () => {
    const at = await open({ at: { bundleId: null } });
    expect(at.has('[data-testid="cfg-choose"]')).toBe(true);
    expect(at.has('[data-total]')).toBe(false);
    await at.choose('cfg-bundle', 'kit');
    expect(at.navigate).toHaveBeenCalledWith([], { queryParams: { bundleId: 'kit' }, queryParamsHandling: 'merge' });
  });
});
