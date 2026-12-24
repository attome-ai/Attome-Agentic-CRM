import type { EntityRecord } from '@attome/xrm';
import { describe, expect, it } from 'vitest';

import { keysOnNote, parseAttachments, readNotes } from './note-data';

const record = (id: string, data: Record<string, unknown>, created_at = '2026-08-14T10:00:00Z') =>
  ({ id, entity_id: 'e', data, created_at, updated_at: created_at, row_version: 3 }) as EntityRecord;

describe('the notes of a record', () => {
  it('hold the replies written to each, oldest first', () => {
    const notes = readNotes(
      [record('n2', { note_text: 'Second', created_by: 'u1' }), record('n1', { note_text: 'First' })],
      [record('r2', { note_id: 'n1', note_text: 'later' }), record('r1', { note_id: 'n1', note_text: 'sooner' })],
    );
    expect(notes.map(note => [note.id, note.author])).toEqual([['n2', 'u1'], ['n1', null]]);
    expect(notes[1].replies.map(reply => reply.text)).toEqual(['sooner', 'later']);
  });

  it('show a title only when it says more than the text begins with', () => {
    const titles = readNotes([
      record('a', { title: 'Call them back', note_text: '**Call** them back\nbefore noon' }),
      record('b', { title: 'Site visit', note_text: 'All fine.' }),
      record('c', { title: 'photo.jpg', note_text: '' }),
    ], []).map(note => note.title);
    expect(titles).toEqual(['', 'Site visit', '']);
  });

  it('keep the files of replies that were moved out of them', () => {
    const [note] = readNotes(
      [record('n1', { note_text: 'x', attachments: '[{"name":"a.pdf","key":"k1"},{"name":"old.pdf"}]' })],
      [record('r1', { note_id: 'n1', attachments: [{ name: 'b.pdf', key: 'k2' }, { name: 'c.pdf', key: 'k3' }], files: ['k3'] })],
    );
    expect(keysOnNote(note.attachments, note.replies)).toEqual(['k1', 'k2']);
    expect(parseAttachments('not json')).toEqual([]);
  });
});
