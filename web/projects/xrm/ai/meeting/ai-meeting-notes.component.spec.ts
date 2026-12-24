import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { AiMeetingNotesComponent, valueText } from './ai-meeting-notes.component';
import { checkedIndexes, parseNotesItems, toMeetingNotes } from './ai-meeting.service';

const RECORD = {
  id: 'n1', row_version: 3,
  data: {
    meeting_id: 'm1', status: 'draft', language: 'ar', summary: 'اتفاق على التجديد', decisions: 'التجديد لمدة سنتين\n\nإضافة التدريب',
    action_items_json: JSON.stringify({
      action_items: [{ text: 'إرسال عرض السعر', owner_hint: 'سارة', due_hint: '2027-03-04' }, { text: 'حجز جلسة الإعداد', owner_hint: null, due_hint: null }, { text: 'مشاركة نموذج البيانات' }],
      record_updates: [{ entity: 'opportunity', record_id: 'o1', attribute: 'amount', value: 5000, quote: 'خمسة آلاف' }, { entity: 'opportunity', record_id: 'o1', attribute: 'stage', value: 'proposal', quote: 'نرسل العرض' }],
    }),
  },
};
const CONFIRM = 'ai/meetings/m1/notes/confirm';

async function open(notesId: string | null = 'n1', record = RECORD) {
  const stub = adminPage('/api/v1/', { 'ai_meeting_notes/n1': record });
  return { ...stub, ...await openInTest(AiMeetingNotesComponent, { meetingId: 'm1', notesId }) };
}

describe('The notes of a meeting', () => {
  it('read in their own language’s direction, each change with the words it comes from', async () => {
    const page = await open();
    expect(page.find('[data-notes]').getAttribute('dir')).toBe('rtl');
    expect(page.page.querySelectorAll('[data-item]')).toHaveLength(3);
    expect(page.text('[data-quote="0"]')).toContain('خمسة آلاف');
    expect(page.page.textContent).toContain('Amount');
  });

  it('send only what is ticked: the tasks are at first, the changes are not', async () => {
    const page = await open();
    await page.press('[data-item="1"]');
    await page.press('[data-update="1"]');
    await page.press('[data-confirm]');
    expect(page.sent).toEqual([['post', CONFIRM, { notes_id: 'n1', action_item_indexes: [0, 2], record_update_indexes: [1] }, { ifMatch: 3 }]]);
  });

  it('send nothing that was not chosen', async () => {
    const page = await open();
    for (const item of [0, 1, 2]) await page.press(`[data-item="${item}"]`);
    await page.press('[data-confirm]');
    expect(page.sent[0][2]).toEqual({ notes_id: 'n1', action_item_indexes: [], record_update_indexes: [] });
  });

  it('are confirmed once', async () => {
    const page = await open('n1', { ...RECORD, data: { ...RECORD.data, status: 'confirmed' } });
    expect(page.has('[data-notes-confirmed]')).toBe(true);
    expect(page.has('[data-confirm]')).toBe(false);
    expect(page.find<HTMLInputElement>('[data-item="0"]').disabled).toBe(true);
  });

  it('are asked for from a recording', async () => {
    const page = await open(null);
    await page.type('input[name="transcriptRef"]', ' doc-7 ');
    await page.submit('form');
    expect(page.sent).toEqual([['post', 'ai/meetings/m1/notes', { transcript_ref: 'doc-7' }]]);
    expect(page.has('[data-notes-queued]')).toBe(true);
  });

  it('are read from the record as it is stored', () => {
    const notes = toMeetingNotes(RECORD);
    expect(notes.decisions).toEqual(['التجديد لمدة سنتين', 'إضافة التدريب']);
    expect(notes.action_items).toHaveLength(3);
    for (const unreadable of ['not json', null]) expect(parseNotesItems(unreadable)).toEqual({ action_items: [], record_updates: [] });
    expect(checkedIndexes([true, false, true])).toEqual([0, 2]);
    expect([5000, 'proposal', null].map(valueText)).toEqual(['5000', 'proposal', '']);
  });
});
