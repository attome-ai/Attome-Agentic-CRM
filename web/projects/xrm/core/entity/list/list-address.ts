import type { ParamMap, UrlTree } from '@angular/router';
import { ListCondition, readConditions, writeConditions } from '@attome/xrm/core/entity/shared';

/** By which column a list is sorted, and which way. */
export interface ListOrder { readonly field: string; readonly descending: boolean }

/** What a person asked a list for, as the page's address keeps it. */
export interface ListAddress {
  readonly view: string | null;
  /** `null` while nobody changed them: then the view's own conditions hold. */
  readonly conditions: readonly ListCondition[] | null;
  /** Only records with this tag; the page of a tag leads here. */
  readonly tag: string | null;
  readonly search: string;
  readonly sort: ListOrder | null;
  readonly page: number;
  /** The records in a narrow list, with the chosen one open beside it. */
  readonly split: boolean;
}

export const NOTHING_ASKED: ListAddress = { view: null, conditions: null, tag: null, search: '', sort: null, page: 1, split: false };

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** `-close_date`: the latest first. Anything that is no order is none. Pure. */
export function readOrder(text: unknown): ListOrder | null {
  return typeof text === 'string' && /^-?\w+$/.test(text) ? { field: text.replace('-', ''), descending: text.startsWith('-') } : null;
}

export function writeOrder({ field, descending }: ListOrder): string { return `${descending ? '-' : ''}${field}`; }

/** What an address asks for; what it does not say, or says wrongly, is left out. Pure. */
export function readAddress(params: ParamMap): ListAddress {
  const tag = params.get('tag');
  const page = Number(params.get('page'));
  return {
    view: params.get('view'),
    conditions: readConditions(params.get('filters')),
    tag: tag && ID.test(tag) ? tag : null,
    search: params.get('q') ?? '',
    sort: readOrder(params.get('sort')),
    page: Number.isInteger(page) && page > 1 ? page : 1,
    split: params.get('split') === '1',
  };
}

/** Puts what is asked for into `tree`; the rest of the address stays as it is. */
export function writeAddress(tree: UrlTree, asked: ListAddress): UrlTree {
  const say = (name: string, value: string | null) => {
    if (value) tree.queryParams[name] = value;
    else delete tree.queryParams[name];
  };
  say('view', asked.view);
  say('filters', asked.conditions && writeConditions(asked.conditions));
  say('tag', asked.tag);
  say('q', asked.search);
  say('sort', asked.sort && writeOrder(asked.sort));
  say('page', asked.page > 1 ? String(asked.page) : null);
  say('split', asked.split ? '1' : null);
  return tree;
}
