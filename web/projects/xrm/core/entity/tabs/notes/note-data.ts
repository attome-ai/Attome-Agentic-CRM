import type { EntityRecord } from '@attome/xrm';

import { titleOf } from './note-format';

/**
 * A file of a note or a reply. The bytes are in the record's `files` field,
 * which holds their keys; this is what is shown for each.
 */
export interface NoteAttachment {
  name: string;
  size_bytes?: number;
  size_formatted?: string;
  content_type?: string;
  /** Missing on what was saved before files were kept: only its name is there. */
  key?: string;
}

/** What a note and a reply have in common. */
interface Written {
  id: string;
  /** Who wrote it; null when the product did. */
  author: string | null;
  at: string;
  text: string;
  attachments: NoteAttachment[];
  /** Keys of the files kept on this record. */
  files: string[];
  rowVersion: number;
  reactions: unknown;
}

export interface NoteReply extends Written { noteId: string }

export interface Note extends Written {
  /** Its title, when it says more than how the text begins. */
  title: string;
  resolved: boolean;
  /** Oldest first. */
  replies: NoteReply[];
}

/** A list of attachments from a stored value (JSON text or a list). Pure. */
export function parseAttachments(value: unknown): NoteAttachment[] {
  let list = value;
  if (typeof value === 'string') {
    try {
      list = JSON.parse(value);
    } catch {
      return [];
    }
  }
  return Array.isArray(list) ? list as NoteAttachment[] : [];
}

function written(record: EntityRecord): Written {
  const text = String(record.data['note_text'] ?? '');
  const files = record.data['files'];
  return {
    id: record.id,
    author: record.data['created_by'] ? String(record.data['created_by']) : null,
    at: record.created_at,
    text,
    attachments: parseAttachments(record.data['attachments']),
    files: Array.isArray(files) ? files.map(String) : [],
    rowVersion: record.row_version,
    reactions: record.data['reactions'],
  };
}

/** A record's notes, each with the replies to it, from the two lists of records (newest first). Pure. */
export function readNotes(notes: readonly EntityRecord[], replies: readonly EntityRecord[]): Note[] {
  const byNote = new Map<string, NoteReply[]>();
  for (const record of [...replies].reverse()) {
    const noteId = String(record.data['note_id'] ?? '');
    byNote.set(noteId, [...(byNote.get(noteId) ?? []), { ...written(record), noteId }]);
  }
  return notes.map(record => {
    const note = written(record);
    const title = String(record.data['title'] ?? '').trim();
    const own = titleOf(note.text);
    return {
      ...note,
      title: !own || title === own ? '' : title,
      resolved: record.data['is_resolved'] === true,
      replies: byNote.get(record.id) ?? [],
    };
  });
}

/**
 * Every file key the note's own record must hold: its attachments', and those
 * of replies that were moved out of the note, whose files stayed on it. Pure.
 */
export function keysOnNote(attachments: readonly NoteAttachment[], replies: readonly NoteReply[]): string[] {
  const kept = replies.flatMap(reply => reply.attachments.filter(file => file.key && !reply.files.includes(file.key)));
  return [...new Set([...attachments, ...kept].flatMap(file => file.key ?? []))];
}
