import { compareText, newId } from '@attome/base';
import { type CanvasNode, flatten } from '@attome/xrm/canvas';

import type { Block, BlockKind, PageSummary } from './services/content-admin.service';
import type { PageSeo } from './seo/seo.service';

// ── The tree a page is edited as ─────────────────────────────────

/** A part of a web page under edit: the page itself, one of its blocks, or a column of a row of them. */
export interface PagePart extends Record<string, unknown> {
  type: 'page' | 'column' | BlockKind;
  id?: string;
  props?: Record<string, unknown>;
  children?: PagePart[];
}
export interface PageDoc { root: PagePart }

/** What is set on the page itself. */
export interface PageFacts {
  title: string;
  address: string;
  /** The day to look at it again; `''` for none. */
  reviewBy: string;
  related: readonly { id: string; title: string }[];
  search: PageSeo;
}

/** More columns than this are too narrow to read; the server takes no more. */
export const MOST_COLUMNS = 4;

const words = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function partOf({ id, kind, props }: Block): PagePart {
  if (kind !== 'columns') return { id, type: kind, props };
  const { columns, ...rest } = props;
  const given = Array.isArray(columns) ? columns as ({ blocks?: Block[] } | null)[] : [];
  return { id, type: 'columns', props: rest, children: given.map(column => ({ type: 'column', children: (column?.blocks ?? []).map(partOf) })) };
}

/** A part as the server keeps it. Pure. */
export function blockOf(part: PagePart): Block {
  const { id = '', props = {} } = part;
  if (part.type !== 'columns') return { id, kind: part.type as BlockKind, props };
  return { id, kind: 'columns', props: { ...props, columns: (part.children ?? []).map(column => ({ blocks: (column.children ?? []).map(blockOf) })) } };
}

/** The tree a page is edited as. Pure. */
export function toDoc(facts: PageFacts, blocks: readonly Block[]): PageDoc {
  return { root: { type: 'page', props: { ...facts }, children: blocks.map(partOf) } };
}

export function factsOf({ root }: PageDoc): PageFacts { return root.props as unknown as PageFacts; }
export function blocksOf({ root }: PageDoc): Block[] { return (root.children ?? []).map(blockOf); }

// ── What can be added ────────────────────────────────────────────

/** The ready-made parts, and the key the server knows each by. */
const READY_MADE: Readonly<Record<string, string>> = {
  banner: 'cta-banner', price: 'pricing-table', quote: 'testimonial-grid', newsletter: 'newsletter-signup',
};
/** What a page can hold, in the order it is offered. A newsletter sign-up does nothing yet, so none is offered. */
export const PARTS = ['heading', 'rich_text', 'image', 'alert', 'columns', 'banner', 'price', 'quote', 'data_table', 'chart', 'form'] as const;

/** What a part is: its kind, or which ready-made part. Pure. */
export function whatIs(part: PagePart): string {
  if (part.type !== 'component') return part.type;
  const key = part.props?.['component_key'];
  return Object.entries(READY_MADE).find(([, known]) => known === key)?.[0] ?? 'newsletter';
}

/** A new part, still without words. `title`: what the page is called, when no heading says it yet. Pure but for its id. */
export function newPart(what: string, title?: string): PagePart {
  const id = newId();
  switch (what) {
    case 'column': return { type: 'column', children: [] };
    case 'columns': return { id, type: 'columns', props: {}, children: [newPart('column'), newPart('column')] };
    case 'heading': return { id, type: 'heading', props: { text: title ?? '', level: title === undefined ? 2 : 1 } };
    case 'rich_text': return { id, type: 'rich_text', props: { html: '' } };
    case 'image': return { id, type: 'image', props: { src: '', alt: '' } };
    case 'alert': return { id, type: 'alert', props: { message: '', variant: 'info' } };
    case 'data_table': return { id, type: 'data_table', props: { query_id: '', page_size: 10 } };
    case 'chart': return { id, type: 'chart', props: { query_id: '' } };
    case 'form': return { id, type: 'form', props: { entity: '', fields: [], submit_label: '' } };
    default: return { id, type: 'component', props: { component_key: READY_MADE[what] } };
  }
}

/** Whether `child` may stand in `parent`: columns stand on the page itself, never in one another. */
export function fits(child: CanvasNode, parent: CanvasNode): boolean {
  if (child['type'] === 'column') {
    const columns = (parent as PagePart).children ?? [];
    return parent['type'] === 'columns' && (columns.includes(child as PagePart) || columns.length < MOST_COLUMNS);
  }
  return parent['type'] === 'page' || (parent['type'] === 'column' && child['type'] !== 'columns');
}

/** The words of formatted text, without its marks. Pure. */
export function plainText(html: unknown): string {
  return words(html).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
}

/** What a part says first, to tell it from others of its kind. Pure. */
export function saysFirst(part: PagePart): string {
  const props = part.props ?? {};
  return [props['text'], plainText(props['html']), props['message'], props['alt'], props['heading'], props['plan_name'], props['quote']].map(words).find(Boolean) ?? '';
}

// ── Addresses ────────────────────────────────────────────────────

/** Addresses that open something else in the app or on the server. */
const TAKEN = [
  'api', 'xrm', 'assets', 'health', 'version', 'pay', 'quote', 'book', 'approval-link', 'esign', 'contract-review', 'r', 'p', 'preferences', 'portal',
];
/** `/guide/first-steps`; Arabic letters only where the deployment lets them (the server says). */
const ADDRESS = /^\/(?:[a-z0-9\u0620-\u064A\u0660-\u0669\u066E-\u06D3\u0750-\u077F-]+(?:\/[a-z0-9\u0620-\u064A\u0660-\u0669\u066E-\u06D3\u0750-\u077F-]+)*)?$/;

/** What is wrong with a page's address; `null` for a good one. Pure. */
export function addressFault(address: string): 'badAddress' | 'takenAddress' | null {
  if (!ADDRESS.test(address)) return 'badAddress';
  return TAKEN.includes(address.split('/')[1]) ? 'takenAddress' : null;
}

/** An address made from a title, below another page's; `''` when the title has no Latin letter or digit. Pure. */
export function addressFor(title: string, below: string | null): string {
  const slug = title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug && `${below === null || below === '/' ? '' : below}/${slug}`;
}

// ── What is left to do ───────────────────────────────────────────

export type PageFault =
  | 'noTitle' | 'badAddress' | 'takenAddress' | 'noText' | 'noPicture' | 'noAlt' | 'noQuery' | 'noType' | 'noForm' | 'noFields' | 'noLink' | 'stillEmpty' | 'emptyColumn' | 'nothing';
type Level = 'error' | 'warning';

/** One thing to look at; a page with an `error` cannot be saved. */
export interface PageCheck {
  readonly key: PageFault;
  readonly level: Level;
  /** Where; the page itself has none. */
  readonly path: string | null;
  readonly part?: PagePart;
}

/** What a ready-made part must say to be more than a frame. */
const SAYS: Readonly<Record<string, string>> = { price: 'plan_name', quote: 'quote' };

/** What one part still needs. Pure. */
function needs(part: PagePart): readonly (readonly [PageFault, Level])[] {
  const props = part.props ?? {};
  const has = (key: string): boolean => !!words(props[key]);
  const what = whatIs(part);
  switch (what) {
    case 'heading': return has('text') ? [] : [['noText', 'error']];
    case 'rich_text': return plainText(props['html']) || /<(img|table|hr)\b/i.test(words(props['html'])) ? [] : [['noText', 'error']];
    case 'alert': return has('message') ? [] : [['noText', 'error']];
    case 'image': return [...(has('src') ? [] : [['noPicture', 'error'] as const]), ...(has('alt') ? [] : [['noAlt', 'warning'] as const])];
    case 'data_table': case 'chart': return has('query_id') ? [] : [['noQuery', 'error']];
    case 'form':
      if ('marketing_form_id' in props) return has('marketing_form_id') ? [] : [['noForm', 'error']];
      return !has('entity') ? [['noType', 'error']] : (props['fields'] as unknown[] | undefined)?.length ? [] : [['noFields', 'warning']];
    case 'column': return part.children?.length ? [] : [['emptyColumn', 'warning']];
    case 'banner': return has('href') ? [] : [['noLink', 'warning']];
    case 'price': case 'quote': return has(SAYS[what]) ? [] : [['stillEmpty', 'warning']];
    default: return [];
  }
}

/** Whether there is nothing to draw of a part yet. Pure. */
export function isBare(part: PagePart): boolean {
  return part.type !== 'column' && needs(part).some(([key, level]) => level === 'error' || key === 'stillEmpty' || key === 'noFields');
}

/** What the server would refuse, and what a visitor would stumble over. Pure. */
export function checkPage(doc: PageDoc): PageCheck[] {
  const { title, address } = factsOf(doc);
  const fault = addressFault(address.trim());
  const parts = flatten(doc, '/root', 'children').slice(1).map(({ path, node }) => ({ path, part: node as PagePart }));
  return [
    ...(title.trim() ? [] : [{ key: 'noTitle', level: 'error', path: null } as const]),
    ...(fault ? [{ key: fault, level: 'error', path: null } as const] : []),
    ...parts.flatMap(({ path, part }) => needs(part).map(([key, level]) => ({ key, level, path, part }))),
    ...(parts.length ? [] : [{ key: 'nothing', level: 'warning', path: null } as const]),
  ];
}

/** Whether a page already has the one heading that names it. Pure. */
export function hasTitle(doc: PageDoc): boolean {
  return flatten(doc, '/root', 'children').some(({ node }) => node['type'] === 'heading' && (node as PagePart).props?.['level'] === 1);
}

// ── The pages of a space ─────────────────────────────────────────

/** A page in the list, with how deep it stands. */
export interface PageRow extends PageSummary { depth: number }

/** The pages as they stand below one another, each level by title. A page whose own page is gone stands at the top. Pure. */
export function pageTree(pages: readonly PageSummary[], locale: string): PageRow[] {
  const known = new Set(pages.map(({ id }) => id));
  const below = new Map<string | null, PageSummary[]>();
  for (const page of [...pages].sort((a, b) => compareText(a.title, b.title, locale))) {
    const parent = page.parent_page_id && known.has(page.parent_page_id) ? page.parent_page_id : null;
    const list = below.get(parent);
    if (list) list.push(page); else below.set(parent, [page]);
  }
  const rows: PageRow[] = [];
  const add = (parent: string | null, depth: number): void => below.get(parent)?.forEach(page => { rows.push({ ...page, depth }); add(page.id, depth + 1); });
  add(null, 0);
  return rows;
}

/** A page and every page below it, by id. Pure. */
export function withAllBelow(pages: readonly PageSummary[], id: string): ReadonlySet<string> {
  const found = new Set([id]);
  for (let before = 0; before < found.size;) {
    before = found.size;
    for (const page of pages) if (page.parent_page_id && found.has(page.parent_page_id)) found.add(page.id);
  }
  return found;
}
