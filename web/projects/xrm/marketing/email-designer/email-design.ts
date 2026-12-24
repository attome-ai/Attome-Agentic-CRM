import { type CanvasNode, flatten } from '@attome/xrm/canvas';

export type EmailLanguage = 'en' | 'ar';
/** Who gets a marketing email. */
export const READERS = ['contact', 'lead'] as const;
export type Reader = (typeof READERS)[number];

/** Content chosen for each reader (`attome_marketing::dynamic_blocks`); the designer keeps it as it is. */
export interface DynamicBlock {
  type: 'dynamic';
  id: string;
  variants: { id: string; condition?: string | null; in_list?: string | null; blocks: EmailBlock[] }[];
  default?: EmailBlock[];
}

/** One part of an email, as the server renders it (`attome_marketing::email_render::EmailBlock`). */
export type EmailBlock =
  | { type: 'heading'; text: string; level?: number }
  | { type: 'text'; text: string }
  | { type: 'image'; src: string; alt: string; href?: string | null; width?: number | null }
  | { type: 'button'; label: string; href: string; plain?: boolean }
  | { type: 'divider' }
  | { type: 'spacer'; height?: number }
  | { type: 'columns'; columns: EmailBlock[][] }
  | DynamicBlock;

/** `attome_marketing::email_render::EmailDesign`. */
export interface EmailDesign {
  blocks: EmailBlock[];
  dir?: 'ltr' | 'rtl';
  width?: number;
  primary_colour?: string;
}

/** What a `marketing_email_design` record holds. */
export interface Email { name: string; subject: string; language: EmailLanguage; design: EmailDesign }

/** A part of the email under edit: what it is set to in `props`, what it holds in `children`. */
export interface EmailNode extends Record<string, unknown> {
  type: 'email' | 'column' | EmailBlock['type'];
  props?: Record<string, unknown>;
  children?: EmailNode[];
}
export interface EmailDoc { root: EmailNode }

/** The widths the server takes. */
export const NARROWEST = 320;
export const WIDEST = 800;
/** What it uses where a design says nothing. */
export const USUAL_WIDTH = 600;
export const USUAL_COLOUR = '#1a56db';
/** The space the server leaves beside each part, on both sides together. */
const BESIDE = 48;
export const TALLEST_SPACE = 200;
/** More columns than this are too narrow to read. */
export const MOST_COLUMNS = 4;
/** Where a link to unsubscribe leads: filled in for each reader as the email goes out. */
export const UNSUBSCRIBE = '{{ unsubscribe_url }}';

const COLOUR = /^#[0-9a-f]{6}$/i;
/** Every record has these, and every send adds the last two. */
const ALWAYS_KNOWN: ReadonlySet<string> = new Set([
  'id', 'created_at', 'created_by', 'modified_at', 'modified_by', 'organization_ref', 'is_active', 'row_version', 'owner_ref', 'owner_type', 'unsubscribe_url', 'tracking_token',
]);

const words = (value: unknown): string => (typeof value === 'string' ? value : '');
const between = (value: unknown, least: number, most: number, usual: number): number => {
  const number = Math.round(Number(value));
  return Number.isFinite(number) && number > 0 ? Math.min(most, Math.max(least, number)) : usual;
};

/** How wide a picture can be in an email of `width`. */
export const widestPicture = (width: number): number => width - BESIDE;

// ── Between what is saved and what is edited ─────────────────────

function nodeOf(block: EmailBlock, width: number): EmailNode {
  switch (block.type) {
    case 'columns': return { type: 'columns', children: block.columns.map(column => ({ type: 'column', children: column.map(inner => nodeOf(inner, width)) })) };
    case 'dynamic': return { type: 'dynamic', props: { block } };
    case 'image': {
      const most = widestPicture(width);
      const full = !block.width || block.width >= most;
      return { type: 'image', props: { src: block.src, alt: block.alt, href: block.href ?? '', full, width: full ? Math.round(most / 2) : block.width } };
    }
    default: {
      const { type, ...props } = block;
      return { type, props };
    }
  }
}

/** The tree an email is edited as. Pure. */
export function toDoc({ name, subject, language, design }: Email): EmailDoc {
  const width = between(design.width, NARROWEST, WIDEST, USUAL_WIDTH);
  return { root: {
    type: 'email',
    props: { name, subject, language, width, colour: COLOUR.test(design.primary_colour ?? '') ? design.primary_colour : USUAL_COLOUR },
    children: design.blocks.map(block => nodeOf(block, width)),
  } };
}

/** A part as the server renders it. Pure. */
export function blockOf(node: EmailNode): EmailBlock {
  const props = node.props ?? {};
  switch (node.type) {
    case 'columns': return { type: 'columns', columns: (node.children ?? []).map(column => (column.children ?? []).map(blockOf)) };
    case 'dynamic': return props['block'] as DynamicBlock;
    case 'heading': return { type: 'heading', text: words(props['text']), level: between(props['level'], 1, 3, 1) };
    case 'image': {
      const href = words(props['href']).trim();
      return {
        type: 'image', src: words(props['src']).trim(), alt: words(props['alt']),
        ...(href ? { href } : {}), ...(props['full'] === false ? { width: between(props['width'], 1, WIDEST, WIDEST) } : {}),
      };
    }
    case 'button': return { type: 'button', label: words(props['label']), href: words(props['href']).trim(), ...(props['plain'] === true ? { plain: true } : {}) };
    case 'spacer': return { type: 'spacer', height: between(props['height'], 1, TALLEST_SPACE, 16) };
    default: return { ...props, type: node.type } as EmailBlock;
  }
}

/** What is saved of the tree under edit. Pure. */
export function fromDoc({ root }: EmailDoc): Email {
  const props = root.props ?? {};
  const language = props['language'] === 'ar' ? 'ar' : 'en';
  return {
    name: words(props['name']).trim(), subject: words(props['subject']).trim(), language,
    design: {
      blocks: (root.children ?? []).map(blockOf), dir: language === 'ar' ? 'rtl' : 'ltr',
      width: between(props['width'], NARROWEST, WIDEST, USUAL_WIDTH), primary_colour: words(props['colour']).toLowerCase() || USUAL_COLOUR,
    },
  };
}

/** The design a record holds; `null` when what is there cannot be read. Pure. */
export function readDesign(text: unknown): EmailDesign | null {
  if (!text) return { blocks: [] };
  try {
    const design = (typeof text === 'string' ? JSON.parse(text) : text) as EmailDesign;
    return Array.isArray(design.blocks) ? design : null;
  } catch { return null; }
}

/** A new part, still without words. Pure. */
export function newPart(type: EmailNode['type'], columns = 2): EmailNode {
  switch (type) {
    case 'heading': return { type, props: { text: '', level: 1 } };
    case 'image': return { type, props: { src: '', alt: '', href: '', full: true, width: 280 } };
    case 'button': return { type, props: { label: '', href: '', plain: false } };
    case 'spacer': return { type, props: { height: 24 } };
    case 'columns': return { type, children: Array.from({ length: columns }, () => newPart('column')) };
    case 'column': return { type, children: [] };
    case 'divider': return { type };
    default: return { type, props: { text: '' } };
  }
}

/** Whether the server takes `child` in `parent`: columns stand in the email itself, never in one another. */
export function fits(child: CanvasNode, parent: CanvasNode): boolean {
  if (child['type'] === 'column') return parent['type'] === 'columns';
  return parent['type'] === 'email' || (parent['type'] === 'column' && child['type'] !== 'columns');
}

// ── What it says ─────────────────────────────────────────────────

/** A stretch of a text; with a `value`, what Attome knows about the reader stands there (`{{ full_name }}`). */
export interface Piece { readonly text: string; readonly value?: string }

/** A text, taken apart at the values in it. Pure. */
export function piecesOf(text: string): Piece[] {
  const pieces: Piece[] = [];
  let at = 0;
  for (const found of text.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)) {
    if (found.index > at) pieces.push({ text: text.slice(at, found.index) });
    pieces.push({ text: found[0], value: found[1].split('|')[0].trim() });
    at = found.index + found[0].length;
  }
  return at < text.length ? [...pieces, { text: text.slice(at) }] : pieces;
}

/** Whether the server lets a link lead there. Pure. */
export function linkOk(address: string): boolean { return /^(https?:\/\/|mailto:|tel:)\S|^\{\{/i.test(address.trim()); }

export function isUnsubscribe(address: unknown): boolean { return /^\{\{\s*unsubscribe_url\s*\}\}$/.test(words(address).trim()); }

/** How well white words can be read on a colour, from 1 to 21 (WCAG). */
export function contrastWithWhite(colour: string): number {
  const [red, green, blue] = [1, 3, 5].map(at => parseInt(colour.slice(at, at + 2), 16) / 255).map(part => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  return 1.05 / (0.2126 * red + 0.7152 * green + 0.0722 * blue + 0.05);
}

// ── What is left to do ───────────────────────────────────────────

export type EmailFault =
  | 'noSubject' | 'valueInSubject' | 'nothing' | 'noText' | 'noLabel' | 'noPicture' | 'noAlt' | 'noLink' | 'badLink' | 'unknownValue' | 'contactOnly' | 'leadOnly' | 'noUnsubscribe' | 'paleColour';

/** One thing to look at; with an `error` in it the email cannot be sent. */
export interface EmailCheck {
  readonly key: EmailFault;
  readonly level: 'error' | 'warning';
  /** Where; the email itself has none. */
  readonly path: string | null;
  readonly node?: EmailNode;
  readonly value?: string;
}

/** Below this, white words on the colour are hard to read even in bold. */
const LEAST_CONTRAST = 3;

/**
 * What keeps an email from being sent, and what a reader would stumble over.
 * `known` says whom each value is known about; without it nothing is said
 * about values. Pure.
 */
export function checkEmail(doc: EmailDoc, known: ReadonlyMap<string, readonly Reader[]> | null): EmailCheck[] {
  const about = doc.root.props ?? {};
  const checks: EmailCheck[] = [];
  const parts = flatten(doc, '/root', 'children').slice(1).map(({ path, node }) => ({ path, node: node as EmailNode }));

  const subject = words(about['subject']);
  if (!subject.trim()) checks.push({ key: 'noSubject', level: 'error', path: null });
  const value = piecesOf(subject).find(piece => piece.value !== undefined);
  if (value) checks.push({ key: 'valueInSubject', level: 'warning', path: null, value: value.text });

  for (const { path, node } of parts) {
    const set = node.props ?? {};
    const say = (key: EmailFault, level: EmailCheck['level'] = 'error', what?: string): void => { checks.push({ key, level, path, node, ...(what ? { value: what } : {}) }); };
    const has = (key: string): boolean => !!words(set[key]).trim();
    const leads = (key: string): void => { if (has(key) && !linkOk(words(set[key]))) say('badLink'); };
    if ((node.type === 'heading' || node.type === 'text') && !has('text')) say('noText', 'warning');
    if (node.type === 'image') {
      if (!has('src')) say('noPicture');
      if (!has('alt')) say('noAlt');
      leads('src');
      leads('href');
    }
    if (node.type === 'button') {
      if (!has('label')) say('noLabel');
      if (!has('href')) say('noLink');
      leads('href');
    }
    if (!known) continue;
    for (const name of new Set(['text', 'label', 'alt', 'href', 'src'].flatMap(key => piecesOf(words(set[key]))).map(piece => piece.value ?? ''))) {
      const readers = known.get(name) ?? [];
      // Something worked out from several values is the server's to judge.
      if (!/^[a-z]\w*$/i.test(name) || ALWAYS_KNOWN.has(name) || readers.length === READERS.length) continue;
      if (!readers.length) say('unknownValue', 'error', name);
      else say(readers[0] === 'contact' ? 'contactOnly' : 'leadOnly', 'warning', name);
    }
  }

  if (!parts.length) checks.push({ key: 'nothing', level: 'error', path: null });
  else if (!JSON.stringify(parts).includes('unsubscribe_url')) checks.push({ key: 'noUnsubscribe', level: 'warning', path: null });
  const colour = words(about['colour']);
  if (COLOUR.test(colour) && contrastWithWhite(colour) < LEAST_CONTRAST && parts.some(({ node }) => node.type === 'button' && node.props?.['plain'] !== true)) {
    checks.push({ key: 'paleColour', level: 'warning', path: null });
  }
  return checks;
}

/** Whether a saved email could go out as it is. Pure. */
export function isReady(email: Email): boolean { return !checkEmail(toDoc(email), null).some(check => check.level === 'error'); }
