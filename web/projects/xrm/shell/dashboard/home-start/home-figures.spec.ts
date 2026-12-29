import type { MenuPage } from '@attome/xrm/core/admin/data';
import type { QueryGroup } from '@attome/xrm/core/query/data';
import { describe, expect, it } from 'vitest';
import { HOME_FIGURES, Writer, figuresFor, mainCurrency, stageBars } from './home-figures';

const writer: Writer = {
  text: (key, params) => (params ? `${key} ${params['amounts'] ?? params['n']}` : key),
  row: parts => parts.join(', '),
  format: { money: (amount, code) => `${code} ${amount}`, moneyShort: (amount, code) => `${code} ~${amount}`, number: value => String(value) },
};
const group = (keys: Record<string, unknown>, values: Record<string, unknown>) => ({ keys, values }) as unknown as QueryGroup;
const read = (id: string, groups: QueryGroup[]) => HOME_FIGURES.find(figure => figure.id === id)!.read(groups, writer);

describe('the figures of Home', () => {
  const page = (name: string, entity: string): MenuPage => ({ id: name, name, route: `/xrm/entity/${entity}/list`, icon: '', where: [] });

  it('are those whose lists the person\'s menu holds, then their first lists', () => {
    const pages = [page('Leads', 'lead'), page('Invoices', 'invoice'), page('Tickets', 'service_ticket'), page('Contacts', 'contact')];
    const { figures, lists } = figuresFor(pages, 3);
    expect(figures.map(figure => figure.id)).toEqual(['tickets', 'invoices']);
    expect(lists).toEqual([{ entity: 'lead', name: 'Leads', route: '/xrm/entity/lead/list' }]);
    expect(figuresFor([], 3)).toEqual({ figures: [], lists: [] });
  });

  it('count in the currency most records are in, and name the others', () => {
    const groups = [group({ currency: 'USD' }, { total: 900, n: 1, late: 0 }), group({ currency: 'SAR' }, { total: 500, n: 4, late: 2 })];
    expect(mainCurrency(groups)?.keys['currency']).toBe('SAR');
    expect(read('deals', groups)).toEqual({ value: 'SAR ~500', note: 'home.deals 5, home.andAlso USD ~900', alarm: 'home.dealsLate 2' });
  });

  it('raise an alarm only when something is wrong', () => {
    expect(read('tickets', [group({ priority: 'low' }, { n: 3 })])).toEqual({ value: '3', note: 'home.noneCritical', alarm: '' });
    expect(read('tickets', [group({ priority: 'low' }, { n: 3 }), group({ priority: 'critical' }, { n: 2 })]))
      .toEqual({ value: '5', note: '', alarm: 'home.critical 2' });
  });

  it('say so when there is nothing', () => {
    expect(read('invoices', [])).toEqual({ value: '0', note: 'home.nothingPastDue', alarm: '' });
    expect(read('deals', []).note).toBe('home.noDeals');
  });
});

describe('open deals by stage', () => {
  it('are drawn in the order of the stages, in one currency, against the largest', () => {
    const groups = [
      group({ stage: 'proposal', currency: 'SAR' }, { total: 50, n: 2 }), group({ stage: 'qualification', currency: 'SAR' }, { total: 200, n: 3 }),
      group({ stage: 'proposal', currency: 'USD' }, { total: 900, n: 1 }), group({ stage: 'renewal', currency: 'SAR' }, { total: 10, n: 1 }),
    ];
    const { currency, bars } = stageBars(groups, ['qualification', 'proposal']);
    expect(currency).toBe('SAR');
    expect(bars.map(bar => [bar.stage, bar.length])).toEqual([['qualification', 100], ['proposal', 25], ['renewal', 5]]);
  });

  it('draw nothing without amounts', () => {
    expect(stageBars([group({ stage: 'proposal', currency: 'SAR' }, { total: 0, n: 2 })], []).bars).toEqual([]);
  });
});
