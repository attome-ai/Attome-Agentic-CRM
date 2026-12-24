import type { EntityRecord, EntitySchema, FieldSchema } from '@attome/xrm';
import { holdsPercent, isLongText } from '@attome/xrm/core/entity/data';
import { ListColumn, isTechnical } from '@attome/xrm/core/entity/list';
import type { ChartCategory, ChartKind, ChartSeries, TimeName } from '@attome/xrm/dashboard/chart';

import type { PageNode } from './page-model';

/** The most columns a list shows when nobody chose them. */
const COLUMNS = 6;
/** The most fields a record's details show when nobody chose them. */
const FACTS = 8;
/** The most lines or groups of bars one chart holds. */
const SERIES = 8;
/** Rows of a list, unless its builder says otherwise. */
export const LIST_ROWS = 10;

/** Fields whose day lies ahead, or says when somebody last wrote: neither is when a thing happened. */
const NOT_WHEN = /^(?:due|close|closing|deadline|expires?|expiry|valid|follow_up|next|required|expected|modified|updated)(?:_|$)/;

const present = <T>(value: T | null | undefined): value is T => value !== null && value !== undefined;

/**
 * The columns of a list: those its builder chose, in their order, else the
 * first few a person reads. What is the same on every row says nothing: the
 * record of the page itself, and a field narrowed to one value.
 */
export function shownColumns(all: readonly ListColumn[], node: PageNode): ListColumn[] {
  const chosen = node.props?.fields;
  if (chosen?.length) return chosen.map(name => all.find(column => column.name === name)).filter(present);
  const settled = new Set([node.binding?.related_by, ...(node.binding?.where ?? []).filter(each => each.op === 'eq').map(each => each.field)]);
  return all.filter(column => column.shown && !isTechnical(column.name) && !settled.has(column.name)).slice(0, COLUMNS);
}

/** What a chart part draws. */
export interface DrawnChart {
  kind: ChartKind;
  categories: ChartCategory[];
  series: ChartSeries[];
  percent: boolean;
}

/** How a chart writes its rows. */
export interface ChartWords {
  text(record: EntityRecord, column: ListColumn): string;
  time(value: unknown): TimeName | null;
  color(at: number): string;
}

/**
 * The rows of a query as a chart: one group per row, called by its first text
 * column and as large as its first figure. With chosen columns, each chosen
 * figure is a line or a bar of its own. `null` when there is no figure to draw.
 */
export function chartOf(records: readonly EntityRecord[], all: readonly ListColumn[], node: PageNode, words: ChartWords): DrawnChart | null {
  const chosen = (node.props?.fields ?? []).map(name => all.find(column => column.name === name)).filter(present);
  const named = [...chosen, ...all].find(column => !column.figure && !isTechnical(column.name));
  const figures = (chosen.some(column => column.figure) ? chosen : all.slice()).filter(column => column.figure);
  const drawn = chosen.some(column => column.figure) ? figures.slice(0, SERIES) : figures.slice(0, 1);
  if (!drawn.length || !named) return null;
  const categories = records.map((record, at): ChartCategory => {
    const time = words.time(record.data[named.name]);
    return time ? { trackKey: `${at}`, ...time, scale: true } : { trackKey: `${at}`, label: words.text(record, named) || '—' };
  });
  return {
    kind: node.props?.chart ?? 'bar',
    categories,
    percent: drawn.every(holdsPercent),
    series: drawn.map((column, at) => ({
      trackKey: column.name,
      name: drawn.length > 1 ? column.label : '',
      color: words.color(at),
      points: records.map((record, row) => ({
        trackKey: `${column.name}-${row}`, label: categories[row].label, value: Number(record.data[column.name]) || 0, key: null,
      })),
    })),
  };
}

/** The columns a timeline tells its story with. */
export interface StoryColumns {
  title: ListColumn | null;
  state: ListColumn | null;
  who: ListColumn | null;
  /** The field that holds what was said or done, in full. */
  text: string | null;
}

/** Which columns say what happened, how it stands, who did it, and in which words. */
export function storyOf(all: readonly ListColumn[], schema: EntitySchema | null): StoryColumns {
  const shown = all.filter(column => column.shown && !isTechnical(column.name));
  const long = new Set((schema?.fields ?? []).filter(field => isLongText(field) || field.field_type === 'rich_text').map(field => field.name));
  const words = shown.filter(column => column.face === 'words' && !column.figure && !long.has(column.name) && !/^date/.test(column.shape.type ?? ''));
  return {
    title: shown.find(column => column.name === schema?.primary_name_attribute && !long.has(column.name)) ?? words.at(0) ?? null,
    state: shown.find(column => column.face === 'state') ?? null,
    who: shown.find(column => column.face === 'person' && !/^(?:created|modified)_by$/.test(column.name))
      ?? all.find(column => column.name === 'created_by') ?? null,
    text: all.find(column => long.has(column.name))?.name ?? null,
  };
}

/** The date a timeline goes by: the one its builder chose, else the first that says when a thing happened. */
export function storyDate(all: readonly ListColumn[], node: PageNode): string {
  const dates = all.filter(column => column.shape.type === 'date' || column.shape.type === 'date_time').map(column => column.name);
  return [node.props?.date, dates.find(name => !NOT_WHEN.test(name) && name !== 'created_at')].find(name => !!name && dates.includes(name)) ?? 'created_at';
}

/** The fields of a record's details: those its builder chose, else the first few that are short. */
export function factFields(schema: EntitySchema | null, chosen: readonly string[] | undefined): FieldSchema[] {
  const fields = schema?.fields ?? [];
  if (chosen?.length) return chosen.map(name => fields.find(field => field.name === name)).filter(present);
  return fields.filter(field => !isTechnical(field.name) && !isLongText(field) && !['rich_text', 'file', 'image'].includes(field.field_type)).slice(0, FACTS);
}
