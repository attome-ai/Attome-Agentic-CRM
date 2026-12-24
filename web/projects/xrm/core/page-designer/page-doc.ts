import type { CanvasNode, EditCommand } from '@attome/xrm/canvas';
import {
  type PageBinding, type PageCondition, type PageDoc, type PageEvent, type PageNode, type PageNodeType, type PageProps, type PageType, staysInside,
} from '@attome/xrm/core/page-runtime';

/**
 * T2-T3: what the page designer changes in a page document
 * (`attome_model::kinds::page`), and what it looks at before one is
 * published. The canvas edits the document itself: its parts under `/root`,
 * its titles and what it is for beside them. All pure.
 */

/** What the server takes at most, and how many reads it warns at. */
export const MOST_PARTS = 500;
export const MOST_LEVELS = 12;
export const MOST_CONDITIONS = 10;
export const MOST_READS = 12;
/** An address, a title and a description are at most this long. */
export const LONGEST = 500;

/** Parts that hold other parts. */
const HOLDERS: ReadonlySet<PageNodeType> = new Set<PageNodeType>(['container', 'tabs']);
/** Parts that read something when the page opens (`perf.rs`). */
const READERS: ReadonlySet<PageNodeType> = new Set<PageNodeType>(['list', 'chart', 'kanban', 'map', 'timeline', 'metric', 'form']);
/** Parts that need a name of their own (`a11y.rs`). */
const NAMED: ReadonlySet<PageNodeType> = new Set<PageNodeType>([...READERS, 'button', 'tabs']);

/** Where the records of a part come from. */
export type SourceKind = 'entity' | 'view' | 'query';
const SOURCE_KINDS: readonly SourceKind[] = ['entity', 'view', 'query'];

/** The sources a part can have; none for a part that shows no rows. A board and a map are drawn from records only. */
export function sourcesOf(type: PageNodeType): readonly SourceKind[] {
  switch (type) {
    case 'list': case 'metric': case 'chart': case 'timeline': return SOURCE_KINDS;
    case 'kanban': case 'map': return ['entity', 'view'];
    default: return [];
  }
}

/** Where a part's records come from now. */
export function sourceOf(binding: PageBinding | undefined): { kind: SourceKind; key: string } | null {
  const kind = SOURCE_KINDS.find(one => binding?.[one]);
  return kind ? { kind, key: binding?.[kind] ?? '' } : null;
}

/** Whether a page is shown on a web portal, where only the records of a type can be read. */
export function isOnPortal({ page_type, audience }: { page_type?: string | null; audience?: string | null }): boolean {
  return page_type === 'portal' || audience === 'portal' || audience === 'public';
}

/** Whether the records of a web portal can be narrowed by a condition: there a field is one value, and nothing else can be asked. */
export function worksOnPortal({ op, value }: PageCondition): boolean {
  return op === 'eq' && !Array.isArray(value) && !String(value ?? '@').startsWith('@');
}

// ── Opening and starting ───────────────────────────────────────

/** The page as the canvas needs it: every section has a list of parts. `filled` tells the server the same, before the first change. */
export function toDesign(doc: PageDoc): { doc: PageDoc; filled: EditCommand[] } {
  const filled: EditCommand[] = [];
  const fill = (node: PageNode, path: string): PageNode => {
    if (!HOLDERS.has(node.type)) return node;
    if (!node.children) filled.push({ op: 'set', path: `${path}/children`, value: [] });
    return { ...node, children: (node.children ?? []).map((child, at) => fill(child, `${path}/children/${at}`)) };
  };
  return { doc: { ...doc, root: fill(doc.root, '/root') }, filled };
}

/** An empty page for `use`. */
export function newPage(use: PageType, entity: string | null = null): PageDoc {
  return {
    page_type: use, title_en: '', title_ar: '',
    ...(use === 'record' && entity ? { entity } : {}),
    ...(use === 'portal' ? { audience: 'portal' as const } : {}),
    root: { id: 'main', type: 'container', children: [] },
  };
}

/** What makes a new page of nothing: each member of the document. */
export function wholePage(doc: PageDoc): EditCommand[] {
  return Object.entries(doc).map(([key, value]) => ({ op: 'set' as const, path: `/${key}`, value }));
}

/** A name for a page nobody has to read: its title, or what is left of it. */
export function nameFrom(title: string, taken: ReadonlySet<string>): string {
  const plain = title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'page';
  for (let n = 1; ; n++) {
    const name = n === 1 ? plain : `${plain}-${n}`;
    if (!taken.has(name)) return name;
  }
}

// ── Parts ──────────────────────────────────────────────────────

/** One part where it stands. */
export interface PlacedPart { node: PageNode; path: string; level: number }

/** Every part of a page in reading order, its outermost section first. */
export function partsOf(doc: PageDoc): PlacedPart[] {
  const walk = (node: PageNode, path: string, level: number): PlacedPart[] =>
    [{ node, path, level }, ...(node.children ?? []).flatMap((child, at) => walk(child, `${path}/children/${at}`, level + 1))];
  return walk(doc.root, '/root', 0);
}

/** New parts with ids nothing on the page has: a tabs part comes with two tabs. */
export function newPart(doc: PageDoc, type: PageNodeType, more: Partial<PageNode> = {}): PageNode {
  const used = new Set(partsOf(doc).map(({ node }) => node.id));
  const make = (kind: PageNodeType, own: Partial<PageNode>): PageNode => {
    let n = 1;
    while (used.has(`${kind}_${n}`)) n++;
    const id = `${kind}_${n}`;
    used.add(id);
    return { id, type: kind, ...own };
  };
  const part = make(type, more);
  if (type === 'container') return { ...part, children: [] };
  return type === 'tabs' ? { ...part, children: [make('container', { children: [] }), make('container', { children: [] })] } : part;
}

/** Whether `child` may go into `parent`: anything into a section, only a section becomes a tab. */
export function fits(child: CanvasNode, parent: CanvasNode): boolean {
  if (parent['type'] === 'container') return true;
  // Some pages have a list as a tab of its own; it may stay one.
  return parent['type'] === 'tabs' && (child['type'] === 'container' || !!(parent['children'] as CanvasNode[] | undefined)?.includes(child));
}

/** What a settings panel changes of a part; `typing` while a person is still writing it. */
export interface PartChange extends Partial<Pick<PageNode, 'binding' | 'component' | 'events' | 'props'>> { typing?: boolean }

/** A part after a change: new settings are added to those it has, and what says nothing is left out. */
export function changedPart(node: PageNode, { typing: _typing, props, ...change }: PartChange): PageNode {
  const { children, ...own } = { ...node, ...change, props: { ...node.props, ...props } };
  return { ...withoutNothing({ ...own, props: withoutNothing(own.props), binding: withoutNothing(own.binding ?? {}) }), ...(children ? { children } : {}) } as PageNode;
}

function withoutNothing(of: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(of).filter(([, value]) =>
    value !== undefined && value !== null && value !== '' && (typeof value !== 'object' || Object.keys(value as object).length > 0)));
}

/** What a page or a part is called in one language. */
export function wordsOf(of: PageProps | PageDoc | undefined, key: 'title' | 'label' | 'text' | 'description', language: 'en' | 'ar'): string {
  const value = (of as Record<string, unknown> | undefined)?.[`${key}_${language}`];
  return typeof value === 'string' ? value.trim() : '';
}

/** The words a part goes by: what stands on a button, else its title. */
function namedBy(type: PageNodeType): 'title' | 'label' {
  return type === 'button' ? 'label' : 'title';
}

/** A part's own name in `language`, else in the other; nothing when nobody gave it one. */
export function ownName(node: PageNode, language: 'en' | 'ar'): string {
  const key = namedBy(node.type);
  return wordsOf(node.props, key, language) || wordsOf(node.props, key, language === 'en' ? 'ar' : 'en')
    || (node.type === 'text' ? wordsOf(node.props, 'text', language) || wordsOf(node.props, 'text', language === 'en' ? 'ar' : 'en') : '');
}

// ── What parts do ──────────────────────────────────────────────

/** What sets a part off that a person can choose something for: pressing a button, choosing a row. */
export function triggerOf(type: PageNodeType): 'click' | 'select' | null {
  return type === 'button' ? 'click' : type === 'list' ? 'select' : null;
}

/** What a part does when it is pressed or a row of it is chosen, and everything else it does. */
export function eventsOf(node: PageNode): { main: PageEvent | null; others: readonly PageEvent[] } {
  const main = (node.events ?? []).find(({ on }) => on === triggerOf(node.type)) ?? null;
  return { main, others: (node.events ?? []).filter(event => event !== main) };
}

/** Whether an address is one the server lets a page lead to. */
export function isAddress(target: string): boolean {
  return staysInside(target) && !target.includes('..') && target.length <= LONGEST;
}

// ── What is left to do ─────────────────────────────────────────

/** Whether something a page names is there; `waiting` while nobody sees it yet. */
export type Found = 'there' | 'waiting' | 'gone' | 'unknown';
/** What a page can name: where records come from, a component, or what an event sets off. */
export type NamedThing = SourceKind | 'component' | PageEvent['do'];

/** Something to look at before publishing; an `error` keeps the server from taking the page. */
export interface PageCheck {
  level: 'error' | 'warning';
  key:
    | 'noType' | 'tooManyParts' | 'tooDeep' | 'tooManyConditions' | 'needsRecordPage' | 'badAddress'
    | 'noTitle' | 'emptyPage' | 'emptySection' | 'noSource' | 'gone' | 'waiting' | 'notLinked' | 'notOnPortal' | 'portalCondition' | 'portalRoles' | 'idle'
    | 'noName' | 'noArabic' | 'noEnglish' | 'manyReads';
  /** The part it is about, and where that is; none for the page as a whole. */
  node: PageNode | null;
  path: string | null;
  count?: number;
}

/**
 * What to fix or look at, the page first, then its parts in reading order.
 * `links` are the fields that link other records to one like the page's own;
 * null while nobody knows them.
 */
export function checkPage(doc: PageDoc, found: (what: NamedThing, key: string) => Found, links: readonly { entity: string; field: string }[] | null = null): PageCheck[] {
  const out: PageCheck[] = [];
  const say = (level: PageCheck['level'], key: PageCheck['key'], at: PlacedPart | null = null, count?: number): void => {
    out.push({ level, key, node: at?.node ?? null, path: at?.path ?? null, ...(count === undefined ? {} : { count }) });
  };
  const [, ...parts] = partsOf(doc);
  const ofRecord = doc.page_type === 'record';
  const onPortal = isOnPortal(doc);
  const titled = (['en', 'ar'] as const).filter(language => wordsOf(doc, 'title', language));

  if (ofRecord && !doc.entity) say('error', 'noType');
  if (parts.length >= MOST_PARTS) say('error', 'tooManyParts', null, MOST_PARTS);
  if (!titled.length) say('warning', 'noTitle');
  if (!parts.length) say('warning', 'emptyPage');
  const reads = parts.filter(({ node }) => READERS.has(node.type)).length;
  if (reads > MOST_READS) say('warning', 'manyReads', null, reads);

  for (const part of parts) {
    const { node, level } = part;
    const { binding } = node;
    const tell = (thing: NamedThing, key: string): void => {
      const is = found(thing, key);
      if (is === 'gone' || is === 'waiting') say('warning', is, part);
    };
    if (level > MOST_LEVELS) say('error', 'tooDeep', part, MOST_LEVELS);
    if (HOLDERS.has(node.type) && !node.children?.length) say('warning', 'emptySection', part);
    if (!ofRecord && (binding?.record || binding?.related_by)) say('error', 'needsRecordPage', part);
    else if (!ofRecord && node.type === 'form') say('warning', 'needsRecordPage', part);
    if ((binding?.where?.length ?? 0) > MOST_CONDITIONS) say('error', 'tooManyConditions', part, MOST_CONDITIONS);
    const source = sourceOf(binding);
    if (sourcesOf(node.type).length && !source) say('warning', 'noSource', part);
    if (source) tell(source.kind, source.key);
    if (ofRecord && links && binding?.entity && binding.related_by && !links.some(link => link.entity === binding.entity && link.field === binding.related_by)) say('warning', 'notLinked', part);
    if (node.type === 'custom') tell('component', node.component ?? '');
    let portalOnly = onPortal && !!source && source.kind !== 'entity';
    for (const event of node.events ?? []) {
      if (event.do === 'navigate' && !isAddress(event.target)) say('error', 'badAddress', part);
      else tell(event.do, event.target);
      portalOnly ||= onPortal && event.do !== 'navigate';
    }
    if (portalOnly) say('warning', 'notOnPortal', part);
    if (onPortal && binding?.where?.some(condition => !worksOnPortal(condition))) say('warning', 'portalCondition', part);
    if (onPortal && node.props?.visible?.roles?.length) say('warning', 'portalRoles', part);
    if (node.type === 'button' && !eventsOf(node).main) say('warning', 'idle', part);
    if (NAMED.has(node.type) && !ownName(node, 'en')) say('warning', 'noName', part);
  }

  // Names in one language only: once for all of them, at the first.
  for (const [language, other, key] of [['ar', 'en', 'noArabic'], ['en', 'ar', 'noEnglish']] as const) {
    const lacking = !titled.length ? [] : parts.filter(({ node }) => NAMED.has(node.type)
      && !wordsOf(node.props, namedBy(node.type), language) && !!wordsOf(node.props, namedBy(node.type), other));
    const page = titled.length === 1 && titled[0] === other ? 1 : 0;
    if (lacking.length + page) say('warning', key, page ? null : lacking[0], lacking.length + page);
  }
  return out;
}
