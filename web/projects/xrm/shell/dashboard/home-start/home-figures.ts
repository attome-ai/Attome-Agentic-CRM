import type { LocalFormat } from '@attome/base';
import { MenuPage, listedType } from '@attome/xrm/core/admin/data';
import type { GroupsSpec, QueryComparison, QueryGroup } from '@attome/xrm/core/query/data';

/** A figure as Home shows it: the number, one line about it, and what is wrong in it. */
export interface Figure {
  value: string;
  note: string;
  alarm: string;
}

/** The words and number formats a figure is written with. */
export interface Writer {
  text(key: string, params?: Record<string, unknown>): string;
  /** Several one after another, with a comma between them. */
  row(parts: readonly string[]): string;
  format: Pick<LocalFormat, 'money' | 'moneyShort' | 'number'>;
}

/** A figure of the working day, asked for only where the person's own menu holds its record list. */
export interface HomeFigure {
  id: string;
  entity: string;
  /** Its name, as a text key. */
  name: string;
  spec: GroupsSpec;
  read(groups: readonly QueryGroup[], writer: Writer): Figure;
}

const compare = (field: string, op: string, value?: unknown): QueryComparison =>
  ({ kind: 'compare', field, op, ...(value === undefined ? {} : { value }) });

const number = (group: QueryGroup, alias: string): number => Number(group.values[alias] ?? 0) || 0;
const sum = (groups: readonly QueryGroup[], alias: string): number =>
  groups.reduce((total, group) => total + number(group, alias), 0);
const count = (writer: Writer, key: string, n: number): string =>
  n ? writer.text(key, { count: n, n: writer.format.number(n) }) : '';

/** Deals nobody has won or lost yet. */
export const OPEN_DEALS = { kind: 'and' as const, all: [compare('stage', 'not_in', ['closed_won', 'closed_lost'])] };

/** The currency most records are in: its total is the figure, the others stand beside it. */
export function mainCurrency(groups: readonly QueryGroup[], alias = 'n'): QueryGroup | null {
  return groups
    .filter(group => typeof group.keys['currency'] === 'string' && group.keys['currency'])
    .reduce<QueryGroup | null>((best, group) => (best && number(best, alias) >= number(group, alias) ? best : group), null);
}

/** "SAR 21.2M", and in the note what comes on top in other currencies. */
function money(groups: readonly QueryGroup[], writer: Writer, short: boolean): { value: string; others: string } {
  const main = mainCurrency(groups);
  const write = (group: QueryGroup): string => {
    const code = String(group.keys['currency']);
    return short ? writer.format.moneyShort(number(group, 'total'), code) : writer.format.money(Math.round(number(group, 'total')), code);
  };
  const others = groups.filter(group => group !== main && group.keys['currency'] && number(group, 'total') !== 0);
  return {
    value: main ? write(main) : writer.format.number(0),
    others: others.length ? writer.text('home.andAlso', { amounts: writer.row(others.map(write)) }) : '',
  };
}

const line = (writer: Writer, ...parts: string[]): string => writer.row(parts.filter(Boolean));

/** The figures a working day starts from, in the order they are offered. */
export const HOME_FIGURES: readonly HomeFigure[] = [
  {
    id: 'deals', entity: 'opportunity', name: 'home.openDeals',
    spec: {
      entity: 'opportunity', where: OPEN_DEALS, group_by: [{ field: 'currency' }],
      aggregates: [
        { func: 'sum', field: 'amount', alias: 'total' },
        { func: 'count', alias: 'n' },
        { func: 'count', alias: 'late', filter: compare('close_date', 'before_today') },
      ],
    },
    read(groups, writer) {
      const { value, others } = money(groups, writer, true);
      return {
        value,
        note: line(writer, count(writer, 'home.deals', sum(groups, 'n')) || writer.text('home.noDeals'), others),
        alarm: count(writer, 'home.dealsLate', sum(groups, 'late')),
      };
    },
  },
  {
    id: 'tickets', entity: 'service_ticket', name: 'home.ticketsWaiting',
    spec: {
      entity: 'service_ticket', where: { kind: 'and', all: [compare('status', 'not_in', ['resolved', 'closed'])] },
      group_by: [{ field: 'priority' }], aggregates: [{ func: 'count', alias: 'n' }],
    },
    read(groups, writer) {
      const critical = sum(groups.filter(group => group.keys['priority'] === 'critical'), 'n');
      return {
        value: writer.format.number(sum(groups, 'n')),
        note: critical ? '' : writer.text('home.noneCritical'),
        alarm: count(writer, 'home.critical', critical),
      };
    },
  },
  {
    id: 'invoices', entity: 'invoice', name: 'home.invoicesPastDue',
    spec: {
      entity: 'invoice',
      where: { kind: 'and', all: [
        compare('open_total', 'gt', 0), compare('due_date', 'before_today'), compare('status', 'not_in', ['draft', 'paid', 'void']),
      ] },
      group_by: [{ field: 'currency' }],
      aggregates: [
        { func: 'sum', field: 'open_total', alias: 'total' },
        { func: 'count', alias: 'n' },
        { func: 'count_distinct', field: 'account_ref', alias: 'customers' },
      ],
    },
    read(groups, writer) {
      const { value, others } = money(groups, writer, false);
      return {
        value,
        note: line(writer, count(writer, 'home.customers', sum(groups, 'customers')) || writer.text('home.nothingPastDue'), others),
        alarm: '',
      };
    },
  },
];

/** How many figures stand side by side, approvals included. */
export const MAX_FIGURES = 4;

/** A record list with the number of records in it: what Home shows where the figures above do not apply. */
export interface ListFigure {
  entity: string;
  name: string;
  route: string;
}

/**
 * What fills Home's row of figures for this person: the working day's figures
 * whose lists their menu holds, then their first record lists, `room` at most.
 */
export function figuresFor(pages: readonly MenuPage[], room: number): { figures: HomeFigure[]; lists: ListFigure[] } {
  const held = new Map(pages.flatMap(page => {
    const entity = listedType(page.route);
    return entity ? [[entity, page] as const] : [];
  }));
  const figures = HOME_FIGURES.filter(figure => held.has(figure.entity)).slice(0, room);
  const taken = new Set(figures.map(figure => figure.entity));
  const lists = [...held]
    .filter(([entity]) => !taken.has(entity))
    .slice(0, Math.max(0, room - figures.length))
    .map(([entity, page]) => ({ entity, name: page.name, route: page.route }));
  return { figures, lists };
}

/** The number of records in a list. */
export const listSpec = (entity: string): GroupsSpec => ({ entity, aggregates: [{ func: 'count', alias: 'n' }] });

/** Open deals by stage, in the currency most of them are in. */
export const STAGE_SPEC: GroupsSpec = {
  entity: 'opportunity', where: OPEN_DEALS, group_by: [{ field: 'stage' }, { field: 'currency' }],
  aggregates: [{ func: 'sum', field: 'amount', alias: 'total' }, { func: 'count', alias: 'n' }],
};

/** One bar: a stage, its total and how long it is beside the longest. */
export interface StageBar {
  stage: string;
  total: number;
  deals: number;
  /** 0 to 100. */
  length: number;
}

/** The bars of the stage chart in the order the stages follow each other; empty when there is nothing to draw. */
export function stageBars(groups: readonly QueryGroup[], order: readonly string[]): { currency: string; bars: StageBar[] } {
  const perCurrency = new Map<string, number>();
  for (const group of groups) {
    const code = group.keys['currency'];
    if (typeof code === 'string' && code) perCurrency.set(code, (perCurrency.get(code) ?? 0) + number(group, 'n'));
  }
  const currency = [...perCurrency].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
  const own = groups.filter(group => group.keys['currency'] === currency && group.keys['stage']);
  const longest = Math.max(0, ...own.map(group => number(group, 'total')));
  const place = (stage: string): number => (order.includes(stage) ? order.indexOf(stage) : order.length);
  const bars = own
    .map(group => ({
      stage: String(group.keys['stage']), total: number(group, 'total'), deals: number(group, 'n'),
      length: longest > 0 ? Math.max(0, (number(group, 'total') / longest) * 100) : 0,
    }))
    .sort((a, b) => place(a.stage) - place(b.stage));
  return { currency, bars: longest > 0 ? bars : [] };
}
