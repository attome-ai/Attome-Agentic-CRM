import { Injectable, inject } from '@angular/core';
import { LangService, LocalFormat, inRow } from '@attome/base';
import { choiceText } from '@attome/xrm';
import { auditAction } from '@attome/xrm/audit/words';
import { FieldNames, FieldText, fieldShape, richTextToPlainText } from '@attome/xrm/core/entity/data';
import { ApprovalWords, actionWords } from '@attome/xrm/core/shipped-names';
import { ACTIVITY, activityIcon } from './activities/activities';
import { MESSAGE, messageIcon } from './messages/messages';
import type { TimelineEntry, TimelineEntryKind } from './timeline/record-timeline.service';

/** What the server says about an entry, by its kind (`attome-records/src/entity_crud/timeline.rs`). */
interface Detail {
  operation?: string | null;
  event_name?: string | null;
  changed_fields?: string[];
  field_name?: string;
  old_value?: string | null;
  new_value?: string | null;
  masked?: boolean;
  subject?: string | null;
  activity_type?: string | null;
  channel?: string | null;
  direction?: string | null;
  from_address?: string | null;
  title?: string | null;
  note_text?: string | null;
  action_type?: string | null;
  status?: string | null;
  flow?: string | null;
  flow_name?: string | null;
  actions?: string[] | null;
  changes?: number | null;
  pages_viewed?: number | null;
  duration_seconds?: number | null;
}

const KIND_ICONS: Readonly<Record<TimelineEntryKind, string>> = {
  audit_event: 'las la-pen', state_transition: 'las la-sync', communication: 'las la-envelope', note: 'las la-sticky-note', activity: 'las la-tasks',
  decision: 'las la-gavel', approval: 'las la-check-circle', flow_run: 'las la-project-diagram', agent_run: 'las la-robot', web_visit: 'las la-globe',
};

/** The event a change of the record's state is written under; what changed says more than its name. */
const STATE_CHANGE = 'state_transition';
/** What is kept with an amount goes without saying when the amount itself is named. */
const WITH_AN_AMOUNT = /_(?:currency|base|rate)$/;
/** Fields named one by one before the rest is counted. */
const NAMED = 3;
/** Milliseconds between the two entries of one thing done. */
const TOGETHER = 5000;

function detailOf(entry: TimelineEntry): Detail {
  return (entry.detail ?? {}) as Detail;
}

/** The fields to speak of: an amount stands for its currency and its rate. */
export function namedFields(fields: readonly string[]): string[] {
  return fields.filter(field => !WITH_AN_AMOUNT.test(field) || !fields.includes(field.replace(WITH_AN_AMOUNT, '')));
}

/** Whether an entry has a name of its own, which says more than the fields it changed. */
function named({ event_name }: Detail): boolean {
  return !!event_name && event_name !== STATE_CHANGE;
}

/**
 * The entries without what is said twice: a change that did nothing but move
 * the record to another state (its own entry says from where to where), the
 * state a new record begins in, and the bare "created" beside one with a
 * name. Pure.
 */
export function withoutEchoes(entries: readonly TimelineEntry[]): TimelineEntry[] {
  return entries.filter(entry => {
    const detail = detailOf(entry);
    const beside = (within: number, test: (other: Detail, kind: TimelineEntryKind) => boolean) => entries.some(other =>
      other !== entry && other.source_record.id === entry.source_record.id
      && Math.abs(Date.parse(other.occurred_at) - Date.parse(entry.occurred_at)) <= within && test(detailOf(other), other.kind));
    if (entry.kind === 'state_transition') {
      return !!detail.old_value || !!detail.masked || !beside(0, other => other.operation === 'created');
    }
    if (entry.kind !== 'audit_event' || named(detail)) return true;
    if (detail.operation === 'created') return !beside(TOGETHER, other => other.operation === 'created' && named(other));
    const changed = detail.changed_fields ?? [];
    return changed.length !== 1 || !beside(0, (other, kind) => kind === 'state_transition' && other.field_name === changed[0]);
  });
}

/** Whether an entry is an email that can be answered. Other messages are answered in their own conversation. */
export function answerable(entry: TimelineEntry): boolean {
  const { channel, status } = detailOf(entry);
  return entry.kind === 'communication' && channel === 'email' && status !== 'draft';
}

/** What happened to a record, in the reader's words. The timeline, the latest entries and the customer's page say it alike. */
@Injectable({ providedIn: 'root' })
export class Happenings {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly fields = inject(FieldNames);
  private readonly values = inject(FieldText);
  private readonly approvals = inject(ApprovalWords);

  icon(entry: TimelineEntry): string {
    const way = wayOf(entry);
    if (way) return entry.kind === 'activity' ? activityIcon(way) : messageIcon(way);
    return KIND_ICONS[entry.kind] ?? 'las la-circle';
  }

  /** What it is, when its text does not say so: "Call", "Note". */
  kind(entry: TimelineEntry): string {
    if (entry.kind === 'audit_event' || entry.kind === 'state_transition' || entry.kind === 'web_visit') return '';
    const way = wayOf(entry);
    if (!way) return this.say(`one.${entry.kind}`);
    return entry.kind === 'activity' ? this.fields.choice(ACTIVITY, 'activity_type', way) : this.fields.choice(MESSAGE, 'channel', way);
  }

  /** Whom a message from outside came from; nothing for what somebody here did. */
  sender(entry: TimelineEntry): string {
    const { direction, from_address: who } = detailOf(entry);
    if (entry.kind !== 'communication' || direction !== 'inbound') return '';
    return who ? this.lang.translate('communications.from', { who }) : this.lang.translate('communications.received');
  }

  /** "Status: Draft → Sent", "Changed: Due date and Amount", or what a message was about. */
  text(entry: TimelineEntry): string {
    const detail = detailOf(entry);
    const { entity } = entry.source_record;
    switch (entry.kind) {
      case 'audit_event': return this.change(entity, detail);
      case 'state_transition': return this.move(entity, detail);
      case 'note': return detail.title || shortened(richTextToPlainText(detail.note_text ?? '')) || this.say('noTitle');
      case 'decision': return this.standing(detail.title || this.say('noTitle'), detail.status);
      case 'approval': return this.standing(this.approvals.of(detail.action_type ?? ''), detail.status);
      case 'flow_run': return this.standing(detail.flow_name || this.words(detail.flow), detail.status);
      case 'agent_run':
        return detail.actions?.length ? this.format.list(detail.actions.map(actionWords)) : this.say('agentChanged', { count: detail.changes ?? 0 });
      case 'web_visit':
        return this.say('visited', { pages: detail.pages_viewed ?? 0, time: this.format.duration((detail.duration_seconds ?? 0) * 1000) });
      // An email that was only written ahead has gone to nobody.
      case 'communication': return this.standing(detail.subject || this.say('noTitle'), detail.status === 'draft' ? detail.status : null);
      default: return detail.subject || this.say('noTitle');
    }
  }

  /** One side of a changed field the way the record shows it. `row` holds the record's values: an amount finds its currency there. */
  value(entity: string, field: string, value: string | null | undefined, row?: Readonly<Record<string, unknown>> | null): string {
    const known = this.fields.field(entity, field);
    return this.values.of(value, known ? fieldShape(known) : { name: field }, row);
  }

  /** What was done, by its operation: "Created". */
  operation(code: string | null | undefined): string {
    const key = `recordHistory.operations.${code}`;
    const words = this.lang.translate(key);
    return words === key ? this.words(code) : words;
  }

  private change(entity: string, { event_name, operation, changed_fields = [] }: Detail): string {
    if (event_name && event_name !== STATE_CHANGE) return auditAction(event_name, null, this.lang);
    const fields = namedFields(changed_fields);
    if (operation !== 'updated' || !fields.length) return this.operation(operation);
    const names = fields.slice(0, NAMED).map(field => this.fields.of(entity, field));
    return fields.length > NAMED
      ? this.say('changedMore', { fields: inRow(names, this.lang), count: fields.length - NAMED })
      : this.say('changed', { fields: this.format.list(names) });
  }

  private move(entity: string, { field_name = 'status', old_value, new_value, masked }: Detail): string {
    const field = this.fields.of(entity, field_name);
    if (masked || !new_value) return this.say('changed', { fields: field });
    const [from, to] = [old_value, new_value].map(value => this.value(entity, field_name, value));
    return from ? this.say('moved', { field, from, to }) : `${field}: ${to}`;
  }

  private standing(what: string, state: string | null | undefined): string {
    return state ? `${what} · ${this.words(state)}` : what;
  }

  private words(code: string | null | undefined): string {
    return choiceText(code ?? '', null, this.lang.current());
  }

  private say(key: string, params?: Record<string, unknown>): string {
    return this.lang.translate(`recordTimeline.${key}`, params);
  }
}

/** The channel of a message, or what sort of activity it is. */
function wayOf(entry: TimelineEntry): string {
  const { channel, activity_type } = detailOf(entry);
  return (entry.kind === 'communication' ? channel : entry.kind === 'activity' ? activity_type : null) ?? '';
}

function shortened(text: string, most = 120): string {
  return text.length > most ? `${text.slice(0, most).trimEnd()}…` : text;
}
