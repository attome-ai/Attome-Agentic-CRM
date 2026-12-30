import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openInTest } from '../../testing/page';
import { pageProviders } from '../../testing/page-providers';
import { CallPage, CallPageComponent, clock } from './call-page.component';

const CALL: CallPage = {
  activity_id: 'a1', analysis_id: 'n1', status: 'done',
  talk: { staff_talk_share: 0.62, longest_monologue_s: 90, interruptions: 3, staff_words_per_minute: null },
  findings: [
    { id: 'f1', kind: 'objection', text: 'Too expensive', start_ms: 65_000, task_ref: null },
    { id: 'f2', kind: 'next_step', text: 'Send the offer', start_ms: 70_000, task_ref: null },
    { id: 'f3', kind: 'question', text: 'At no known moment', start_ms: null, task_ref: null },
  ],
  scorecard: [
    { id: 's1', question_key: 'greeted', question: 'Did they greet?', proposed_value: 'yes', confirmed_value: null, row_version: 4 },
    { id: 's2', question_key: 'asked_budget', question: null, proposed_value: 'no', confirmed_value: 'unclear', row_version: 1 },
  ],
  may_confirm: true,
  comments: [{ id: 'c1', at_ms: 5000, body: 'A good opening', author: 'u1', created_at: '2026-11-01T09:00:00Z' }],
  transcript: [
    { start_ms: 1000, speaker: 'customer', text: 'السعر مرتفع جدا' },
    { start_ms: 4000, speaker: 'staff', text: 'Let me explain the plans.' },
  ],
};

async function open(part: Partial<CallPage> = {}) {
  const get = vi.fn((path: string) => of(path.endsWith('/recording') ? { download_url: 'https://files.test/call.mp3', expires_in_secs: 60 } : { ...CALL, ...part }));
  const post = vi.fn((_path: string, _body: object) => of({}));
  TestBed.configureTestingModule({ providers: pageProviders({ get, post }) });
  const page = await openInTest(CallPageComponent, { activityId: 'a1' });
  return { ...page, get, post, player: () => page.find('audio') as HTMLAudioElement };
}

describe('CallPageComponent', () => {
  const play = vi.fn(async () => undefined);
  beforeEach(() => { vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play); });
  afterEach(() => { vi.restoreAllMocks(); play.mockClear(); });

  it('plays from the moment that was pressed, and fetches the recording once', async () => {
    const { press, player, get, settle, has } = await open();
    expect(player().hidden).toBe(true);
    await press('[data-testid="highlight"]');
    await settle();
    expect([player().src, player().currentTime, player().hidden, has('[data-testid="play"]')]).toEqual(['https://files.test/call.mp3', 65, false, false]);
    await press('[data-testid="segment"] button');
    expect(player().currentTime).toBe(1);
    expect(play).toHaveBeenCalledTimes(2);
    // Each time the recording is fetched is written down as a playback.
    expect(get.mock.calls.filter(([path]) => path.endsWith('/recording'))).toHaveLength(1);
  });

  it('shows what was said in its own direction, and only moments that are known', async () => {
    const { fixture } = await open();
    const all = (selector: string) => [...fixture.nativeElement.querySelectorAll(selector)] as HTMLElement[];
    expect(all('[data-testid="segment"] p').map(line => line.dir)).toEqual(['auto', 'auto']);
    expect(all('[data-testid="highlight"]').map(one => one.textContent?.trim())).toEqual(['1:05', '1:10']);
    expect(clock(65_000)).toBe('1:05');
  });

  it('says how the talk was shared in shares and lengths of time', async () => {
    const { text, find } = await open();
    expect([...find('[data-testid="talk"]').querySelectorAll('dd')].map(one => one.textContent)).toEqual(['62%', '1:30', '3']);
    expect(text('[data-testid="comments"]')).toContain('A good opening');
  });

  it('asks a manager about the suggested answers, in the words of the question', async () => {
    const { text, press, post, has } = await open();
    expect(text('[data-testid="scorecard"]')).toContain('Did they greet?');
    expect(text('[data-testid="scorecard"]')).toContain('Asked budget');
    await press('[data-confirm="no"]');
    expect(post).toHaveBeenCalledWith('/api/v1/callintel/scorecard-answers/s1/confirm', { value: 'no', row_version: 4 });
    TestBed.resetTestingModule();
    expect((await open({ may_confirm: false })).has('[data-confirm]')).toBe(false);
    expect(has('[data-confirm]')).toBe(true);
  });

  it('writes a comment about the moment being played, and makes a task from a next step', async () => {
    const { type, press, post, player, find } = await open();
    player().currentTime = 12.3;
    await type('[data-note]', ' Slow down here ');
    await press('[data-comment]');
    expect(post).toHaveBeenCalledWith('/api/v1/callintel/calls/a1/comments', { at_ms: 12_300, body: 'Slow down here' });
    expect((find('[data-note]') as HTMLTextAreaElement).value).toBe('');
    await press('[data-task]');
    expect(post).toHaveBeenCalledWith('/api/v1/callintel/findings/f2/task', {});
  });
});
