import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { AiMeetingBriefComponent, textDir } from './ai-meeting-brief.component';

const BRIEF = { id: 'b1', meeting_id: 'm1', status: 'ready', language: 'ar', brief_text: 'هدف الاجتماع: مراجعة التجديد', generated_at: '2027-03-01T08:00:00Z', row_version: 2 };

async function open(answers: Record<string, unknown>) {
  const stub = adminPage('/api/v1/ai/meetings/m1/', answers);
  return { ...stub, ...await openInTest(AiMeetingBriefComponent, { meetingId: 'm1' }) };
}

describe('The brief before a meeting', () => {
  it('reads in its own language’s direction', async () => {
    const page = await open({ brief: BRIEF });
    expect(page.find('[data-brief-text]').getAttribute('dir')).toBe('rtl');
    expect(page.text('[data-brief-text]')).toContain('مراجعة التجديد');
    expect(textDir('en')).toBe('ltr');
  });

  it('is nothing wrong when there is none yet', async () => {
    const page = await open({});
    expect(page.has('[role="alert"]')).toBe(false);
    expect(page.page.textContent).toContain('aiMeeting.brief.none');
  });

  it('is written again, or says what it waits for', async () => {
    const page = await open({ brief: BRIEF, 'post brief/regenerate': of({ status: 'approval_required' }) });
    await page.press('[data-write]');
    expect(page.sent).toEqual([['post', 'brief/regenerate', {}]]);
    expect(page.text('[role="status"]')).toContain('aiMeeting.brief.pending.approval_required');
    page.all['post brief/regenerate'] = of({ status: 'completed' });
    page.all['brief'] = { ...BRIEF, brief_text: 'Newer', language: 'en' };
    await page.press('[data-write]');
    expect(page.text('[data-brief-text]')).toBe('Newer');
  });

  it('says when it could not be written', async () => {
    expect((await open({ brief: { ...BRIEF, status: 'failed', brief_text: null } })).has('[data-brief-failed]')).toBe(true);
  });
});
