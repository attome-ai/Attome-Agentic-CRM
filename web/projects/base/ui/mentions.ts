import type { Observable } from 'rxjs';

/** Somebody or something a text names. */
export interface Mentioned {
  kind: 'user' | 'team' | 'record';
  id: string;
  /** A record's type. */
  entity?: string;
}

/** Something that can be mentioned, as the list shows it. */
export interface MentionCandidate extends Mentioned {
  label: string;
  /** A second line: an email, a record's type. */
  detail?: string;
}

/** Looks up candidates for what follows the `@`. */
export type MentionSearch = (query: string) => Observable<MentionCandidate[]>;

/** The `@query` being typed: where it starts and what it says. */
export interface ActiveMention {
  start: number;
  query: string;
}

/** Longest query looked up. */
const MAX_QUERY = 40;

/**
 * The `@query` ending at `caret`, if one is being typed: an `@` at the start
 * or after a space, followed by no space. Pure.
 */
export function activeMention(text: string, caret: number): ActiveMention | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at < 0) return null;
  if (at > 0 && !/\s/.test(before.charAt(at - 1))) return null;
  const query = before.slice(at + 1);
  if (query.startsWith('[') || /\s/.test(query) || query.length > MAX_QUERY) return null;
  return { start: at, query };
}

/**
 * The token a mention is saved as (the server reads `user` and `team`, a
 * record is a link). Ids, never names, so a rename keeps the mention. Pure.
 */
export function mentionToken(m: Mentioned): string {
  return m.kind === 'record' ? `@[record:${m.entity ?? ''}/${m.id}]` : `@[${m.kind}:${m.id}]`;
}

/** A saved text cut into plain pieces and what it names; anything malformed stays text. Pure. */
export function mentionParts(text: string): (string | Mentioned)[] {
  const parts: (string | Mentioned)[] = [];
  let from = 0;
  for (const found of text.matchAll(/@\[(?:(user|team):([^\]\s/]+)|record:([^\]\s/]+)\/([^\]\s]+))\]/g)) {
    if (found.index > from) parts.push(text.slice(from, found.index));
    const [token, kind, id, entity, record] = found;
    parts.push(kind ? { kind: kind as 'user' | 'team', id } : { kind: 'record', entity, id: record });
    from = found.index + token.length;
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

/**
 * The names a text shows while somebody writes it, for the tokens it is saved
 * with. A name that is typed over is no longer a mention.
 */
export class WrittenMentions {
  private readonly tokens = new Map<string, string>();

  /** What to write for `m`; a second one of the same name has its detail after it. */
  write(m: MentionCandidate): string {
    const token = mentionToken(m);
    let name = `@${m.label}`;
    for (let n = 2; (this.tokens.get(name) ?? token) !== token; n++) {
      name = `@${m.label} (${n === 2 && m.detail ? m.detail : n})`;
    }
    this.tokens.set(name, token);
    return name;
  }

  /** The text as it is saved. */
  toIds(text: string): string {
    const names = [...this.tokens.keys()].sort((a, b) => b.length - a.length)
      .map(name => name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'));
    if (!names.length) return text;
    return text.replace(new RegExp(`(?:${names.join('|')})(?![\\p{L}\\p{N}])`, 'gu'), name => this.tokens.get(name) ?? name);
  }

  /** A saved text as somebody changes it; what has no name keeps its token. */
  toNames(text: string, nameOf: (m: Mentioned) => string | null | undefined): string {
    return mentionParts(text).map(part => {
      if (typeof part === 'string') return part;
      const label = nameOf(part);
      return label ? this.write({ ...part, label }) : mentionToken(part);
    }).join('');
  }
}
