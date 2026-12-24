import { mentionParts, mentionToken, type Mentioned } from '@attome/base/ui';

/**
 * A note is plain text with light marks, so search, the timeline and exports
 * read it as written; the page shows the marks formatted:
 *
 * - `**bold**`, `_italic_`, `` `code` ``;
 * - a line starting `- ` is a list item, `> ` a quote;
 * - an `http(s)://` address is a link (new tab, no referrer);
 * - a mention (`@[user:id]`, `@[team:id]`, `@[record:entity/id]`) is the
 *   name of whom it means, a record's name a link to it.
 *
 * Everything is escaped first, so the only markup in the result is what this
 * file writes; Angular's sanitiser checks `[innerHTML]` again.
 */

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** `text` with every HTML-special character escaped. Pure. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, c => ESCAPES[c]);
}

/** What somebody or something named in a text is called. */
export type NameOf = (m: Mentioned) => string;

function mention(token: string, nameOf: NameOf): string {
  const [named] = mentionParts(token);
  if (typeof named === 'string') return token;
  const name = `@${escapeHtml(nameOf(named))}`;
  return named.kind === 'record'
    ? `<a href="/xrm/entity/${encodeURIComponent(named.entity ?? '')}/form?id=${encodeURIComponent(named.id)}">${name}</a>`
    : `<strong>${name}</strong>`;
}

/** The inline marks of one escaped line. Pure. */
function inline(line: string, nameOf: NameOf): string {
  return line
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])_([^_]+)_(?=$|[\s).,!?:;])/g, '$1<em>$2</em>')
    .replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)]/g, url =>
      `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`)
    .replace(/@\[[^\]\s]+\]/g, token => mention(token, nameOf));
}

/** A note's text as safe HTML with its marks formatted. Pure. */
export function renderNoteText(text: string | null | undefined, nameOf: NameOf): string {
  if (!text) return '';
  const out: string[] = [];
  let list = false;
  for (const raw of escapeHtml(text).split(/\r?\n/)) {
    const item = /^\s*-\s+(.*)$/.exec(raw);
    if (item) {
      if (!list) out.push('<ul>');
      list = true;
      out.push(`<li>${inline(item[1], nameOf)}</li>`);
      continue;
    }
    if (list) out.push('</ul>');
    list = false;
    const quote = /^&gt;\s?(.*)$/.exec(raw);
    out.push(quote ? `<blockquote>${inline(quote[1], nameOf)}</blockquote>` : `${inline(raw, nameOf)}<br>`);
  }
  if (list) out.push('</ul>');
  return out.join('').replace(/(<br>)+$/, '');
}

/** The text without its codes, as it is copied elsewhere. Pure. */
export function readNoteText(text: string, nameOf: NameOf): string {
  return mentionParts(text).map(part => (typeof part === 'string' ? part : `@${nameOf(part)}`)).join('');
}

/**
 * What to tell people after a text was changed: the new text with only those
 * it names now and did not before; empty when there are none. Pure.
 */
export function newMentions(before: string, after: string, nameOf: NameOf): string {
  const known = new Set(mentionParts(before).filter(part => typeof part !== 'string').map(mentionToken));
  const parts = mentionParts(after);
  if (!parts.some(part => typeof part !== 'string' && !known.has(mentionToken(part)))) return '';
  return parts.map(part => {
    if (typeof part === 'string') return part;
    const token = mentionToken(part);
    return known.has(token) ? `@${nameOf(part)}` : token;
  }).join('');
}

/** Longest title made from a text. */
const TITLE = 120;

/** The title a text gives itself: its first words, without marks and names. Pure. */
export function titleOf(text: string): string {
  const plain = mentionParts(text).filter(part => typeof part === 'string').join('');
  const line = plain.split(/\r?\n/).map(one => one
    .replace(/^\s*(?:-|>)\s+/, '')
    .replace(/\*\*|`/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s([,.;:!?])/g, '$1')
    .trim()).find(one => /[\p{L}\p{N}]/u.test(one)) ?? '';
  return line.length > TITLE ? `${line.slice(0, TITLE - 1).trimEnd()}…` : line;
}

/** A formatting mark the toolbar adds. */
export type NoteMark = 'bold' | 'italic' | 'code' | 'list' | 'quote';

/**
 * `text` with `mark` put around the selection `[start, end)` (or, for a
 * line mark, at the start of each selected line), and the new selection.
 * Pure.
 */
export function applyMark(text: string, start: number, end: number, mark: NoteMark): { text: string; start: number; end: number } {
  if (mark === 'list' || mark === 'quote') {
    const prefix = mark === 'list' ? '- ' : '> ';
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const block = text.slice(lineStart, end);
    const marked = block.split('\n').map(l => (l.startsWith(prefix) ? l : prefix + l)).join('\n');
    return {
      text: text.slice(0, lineStart) + marked + text.slice(end),
      start: lineStart,
      end: lineStart + marked.length,
    };
  }
  const wrap = mark === 'bold' ? '**' : mark === 'italic' ? '_' : '`';
  const selected = text.slice(start, end);
  return {
    text: text.slice(0, start) + wrap + selected + wrap + text.slice(end),
    start: start + wrap.length,
    end: end + wrap.length,
  };
}

/** The files a drop or paste carries. Pure over the transfer. */
export function filesOf(transfer: DataTransfer | null | undefined): File[] {
  return transfer?.files?.length ? Array.from(transfer.files) : [];
}
