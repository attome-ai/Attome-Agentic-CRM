import { Injectable, inject } from '@angular/core';
import { SdkService } from '@attome/base';
import type { EntityRecord } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import { type Observable, catchError, map, of, switchMap } from 'rxjs';
import type { About } from '../activities/activities';

/** The record type of an email, a text, a chat message and a word between colleagues. */
export const MESSAGE = 'communication';
/** What became of a message is kept beside it, one event after the other. */
const EVENT = 'communication_event';
/** The most a record's tab lists, and the most events that are read for them. */
const MOST = 25;
const MOST_EVENTS = 200;

/**
 * What is said when several things happened, or a message went to several
 * people: trouble first, then the most that happened.
 */
const OUTCOMES: readonly string[] = ['failed', 'bounced', 'suppressed', 'clicked', 'opened', 'delivered', 'sent', 'queued'];

const ICONS: Readonly<Record<string, string>> = {
  email: 'las la-envelope', internal: 'las la-user-friends', web_chat: 'las la-comments', portal: 'las la-globe', call: 'las la-phone', phone: 'las la-phone',
  meeting: 'las la-calendar', google_review: 'las la-star',
};

/** The sign of what a message came by. */
export function messageIcon(channel: string): string {
  return ICONS[channel] ?? 'las la-comment-dots';
}

/** Something that happened to a message that went out: it was opened, or came back. */
export interface MessageEvent {
  readonly what: string;
  /** Whose address, or what the mail server said. */
  readonly detail: string;
  readonly at: string | null;
}

/** The same as the server keeps it. */
interface EventRow {
  readonly communication_id: string;
  readonly event_type: string | null;
  readonly detail: string | null;
  readonly occurred_at: string | null;
}

/** A message on a record. */
export interface RecordMessage {
  readonly id: string;
  readonly about: About;
  readonly channel: string;
  readonly subject: string;
  readonly text: string;
  /** It came in from outside. */
  readonly received: boolean;
  readonly from: string;
  readonly to: string;
  /** The colleagues it was written to, by their ids. */
  readonly colleagues: readonly string[];
  /** Who of the staff wrote it. */
  readonly author: string | null;
  readonly at: string | null;
  /** Where one that goes out stands: `draft`, `scheduled`, `sent`, `opened`, `failed`, …; empty when nothing is known. */
  readonly state: string;
  readonly events: readonly MessageEvent[];
}

/** An email to send. */
export interface Mail {
  readonly to: readonly string[];
  readonly subject: string;
  readonly text: string;
  /** When it goes out; now without. */
  readonly at: string | null;
  /** The record's own files that go with it. */
  readonly files: readonly string[];
  /** The message it answers, whose thread it joins. */
  readonly answers: string | null;
  /** The draft it was, which is gone then. The server knows which message a draft answers. */
  readonly draft: string | null;
  /** The same for a second try of the same email: when the first one went through after all, it goes out once. */
  readonly key: string;
}

/** A text to begin with, suggested for the record. */
export interface MailTemplate {
  readonly id: string;
  readonly name: string;
  readonly folder: string | null;
  readonly reply: string;
}

export interface RecordFile {
  readonly key: string;
  readonly name: string;
}

/** The addresses in what somebody typed or pasted: `Sara Ali <sara@x.sa>; omar@x.sa`. */
export function addressesIn(text: string): string[] {
  return text.split(/[,;\n]+/).flatMap(part => /<([^<>]+)>/.exec(part)?.[1] ?? part.split(/\s+/)).map(one => one.trim()).filter(Boolean);
}

/** Whether an address can be one. The mail server has the last word. */
export function isAddress(text: string): boolean {
  return /^[^\s@]+@[^\s@]+$/.test(text);
}

/** "Re: " once, however often a message goes back and forth. */
export function answerSubject(subject: string): string {
  return /^\s*re:/i.test(subject) ? subject.trim() : `Re: ${subject}`.trim();
}

const MARKUP = /<(?:p|br|div|a|table|html|body|ul|ol|h[1-6]|strong|em|span)\b[^>]*>/i;
const LINE_ENDS = /<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/blockquote)\b[^>]*>/gi;

/**
 * The text of a message the way it reads. An HTML one is given without its
 * marks: `DOMParser` builds an inert document, nothing in it runs or loads.
 */
export function readable(body: string): string {
  if (!MARKUP.test(body)) return body.trim();
  const page = new DOMParser().parseFromString(body.replace(/\s+/g, ' ').replace(LINE_ENDS, '\n'), 'text/html');
  page.querySelectorAll('style, script, title').forEach(one => one.remove());
  return (page.body.textContent ?? '').replace(/[^\S\n]*\n[^\S\n]*/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** The ids kept as text: `["…","…"]`. */
function idsIn(text: string): string[] {
  try {
    const ids: unknown = JSON.parse(text || '[]');
    return Array.isArray(ids) ? ids.map(String) : [];
  } catch {
    return [];
  }
}

function messageOf({ id, data }: Pick<EntityRecord, 'id' | 'data'>): RecordMessage {
  const text = (name: string) => (data[name] == null ? '' : String(data[name]).trim());
  const received = text('direction') === 'inbound';
  const [channel, to] = [text('channel') || 'other', text('to_addresses')];
  return {
    id, about: { entity: text('entity_name'), id: text('record_id') }, channel, received, to,
    subject: text('subject'), text: readable(text('body')),
    // Of a text or a chat message the one address is that of the other side.
    from: text('from_address') || (received && channel !== 'email' ? to : ''),
    colleagues: idsIn(text('recipient_user_ids')), author: text('author_id') || null, at: text('sent_at') || text('created_at') || null,
    state: text('status') === 'draft' ? 'draft' : '', events: [],
  };
}

/** A message with what became of it. */
function told(message: RecordMessage, events: readonly MessageEvent[], now = Date.now()): RecordMessage {
  const state = OUTCOMES.find(one => events.some(({ what }) => what === one)) ?? '';
  const waits = state === 'queued' && Date.parse(message.at ?? '') > now;
  return { ...message, state: waits ? 'scheduled' : state, events: events.filter(({ what }) => what !== 'queued') };
}

/** The messages of a record, and the emails written on it. */
@Injectable({ providedIn: 'root' })
export class Messages {
  private readonly records = inject(EntityService);
  private readonly sdk = inject(SdkService);

  /** The newest messages of a record, drafts first, and how many there are in all. */
  of({ entity, id }: About): Observable<{ rows: RecordMessage[]; total: number }> {
    const filters = [{ field: 'entity_name', op: 'eq' as const, value: entity }, { field: 'record_id', op: 'eq' as const, value: id }];
    return this.records.list(MESSAGE, { filters, sorts: [{ field: 'sent_at', dir: 'desc' }], limit: MOST }).pipe(
      switchMap(({ data, meta }) => this.withEvents(data.map(messageOf)).pipe(map(rows => ({
        rows: [...rows.filter(row => row.state === 'draft'), ...rows.filter(row => row.state !== 'draft')], total: meta.total,
      })))),
    );
  }

  one(id: string): Observable<RecordMessage> {
    return this.records.get(MESSAGE, id).pipe(map(messageOf));
  }

  /** Sends an email. It goes out through the queue, so what became of it is known later. */
  send({ entity, id }: About, { to, subject, text, at, files, answers, draft, key }: Mail): Observable<unknown> {
    const body = { to: [...to], subject, body: text, ...(at && { send_at: at }), ...(files.length && { attachments: [...files] }) };
    const messages = `/api/v1/${entity}/${id}/communications`;
    return answers
      ? this.sdk.post(`${messages}/${answers}/reply`, { body }, { idempotencyKey: key })
      : this.sdk.post(messages, { body: { channel: 'email', ...body, ...(draft && { draft }) } }, { idempotencyKey: key });
  }

  /** Throws a draft away. */
  discard({ id, about }: Pick<RecordMessage, 'id' | 'about'>): Observable<unknown> {
    return this.sdk.delete(`/api/v1/${about.entity}/${about.id}/communications/${id}`);
  }

  /** The texts to begin with; none when they cannot be read. */
  templates({ entity, id }: About): Observable<MailTemplate[]> {
    return this.sdk.get<{ items: MailTemplate[] }>('/api/v1/model/reply-suggestions', { query: { entity, record_id: id, channel: 'email' } })
      .pipe(map(({ items }) => items), catchError(() => of([])));
  }

  /** Counts a template that was used, so the good ones come up first. */
  used(template: string, { entity, id }: About): void {
    this.sdk.post(`/api/v1/model/reply-templates/${template}/used`, { body: { entity, record_id: id } }).subscribe({ error: () => undefined });
  }

  /** The files kept on a record; none when they cannot be read. */
  files({ entity, id }: About): Observable<RecordFile[]> {
    const filters = [{ field: 'entity_name', op: 'eq' as const, value: entity }, { field: 'record_id', op: 'eq' as const, value: id }];
    return this.records.list('attome_document', { filters, limit: 50 }).pipe(
      map(({ data }) => data.filter(one => !!one.data['file']).map(one => ({ key: String(one.data['file']), name: String(one.data['name'] ?? one.data['file']) }))),
      catchError(() => of([])),
    );
  }

  private withEvents(rows: RecordMessage[]): Observable<RecordMessage[]> {
    const sent = rows.filter(row => !row.received && row.state !== 'draft').map(row => row.id);
    if (!sent.length) return of(rows);
    const query = {
      'filter[communication_id][in]': sent.join(','), select: 'communication_id,event_type,detail,occurred_at', sort: '-occurred_at', page_size: String(MOST_EVENTS),
    };
    return this.sdk.get<{ items: EventRow[] }>(`/api/v1/${EVENT}`, { query }).pipe(
      map(({ items }) => rows.map(row => (sent.includes(row.id) ? told(row, items.filter(one => one.communication_id === row.id).map(one => ({
        what: one.event_type ?? '', detail: one.detail ?? '', at: one.occurred_at ?? null,
      }))) : row))),
      // What became of them is extra: the messages show without it.
      catchError(() => of(rows)),
    );
  }
}
