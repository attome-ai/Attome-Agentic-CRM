import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { openInTest } from '../../../testing/page';
import { pageProviders } from '../../../testing/page-providers';
import type { MessageView } from '../services/chat.service';
import { ChatMessageComponent } from './chat-message.component';

const ARTICLE = '01900000-0000-7000-8000-0000000000a1';
const SOURCE = {
  item_id: ARTICLE, data_source_id: '01900000-0000-7000-8000-0000000000d5', title: 'Refund policy',
  heading_path: ['Scope', 'Exceptions'], truncated: true, stale: false, fetched_at: null,
};

function said(part: Partial<MessageView>): MessageView {
  return {
    id: 'm1', ordinal: 2, role: 'assistant', content: '', turn_id: 't1', terminal_state: 'completed', model_id: 'model-x', prompt_version: 'v3',
    citations: [], grounding: 'none', created_at: '2026-09-22T00:00:00Z', ...part,
  };
}

async function draw(part: Partial<MessageView>, inputs: Record<string, unknown> = {}) {
  TestBed.configureTestingModule({ providers: pageProviders({ get: () => of({ fields: [] }) }) });
  return openInTest(ChatMessageComponent, { message: said(part), ...inputs });
}

describe('ChatMessageComponent', () => {
  /** C10-B / C11 B4: only a finished answer is judged; the same vote again says nothing new. */
  it('asks whether a finished answer helped, and passes a new vote on', async () => {
    const page = await draw({ content: 'ok', feedback: 'up' });
    const votes: string[] = [];
    page.fixture.componentInstance.voted.subscribe(vote => votes.push(vote));
    expect(page.find('[data-vote="up"]').getAttribute('aria-pressed')).toBe('true');
    await page.press('[data-vote="up"]');
    await page.press('[data-vote="down"]');
    expect(votes).toEqual(['down']);
  });

  it('says how a turn ended when it did not finish, and does not ask about it then', async () => {
    const page = await draw({ terminal_state: 'cancelled' });
    expect(page.has('[data-testid="message-rate"]')).toBe(false);
    expect(page.text('.notice')).toBe('aiChat.terminal.cancelled');
    expect(page.find('.notice').hasAttribute('data-tone')).toBe(false);
    await page.give({ message: said({ terminal_state: 'max_steps' }) });
    expect(page.text('.notice')).toBe('aiChat.terminal.max_steps');
    await page.give({ message: said({ terminal_state: 'awaiting_confirmation' }) });
    expect(page.has('.notice')).toBe(false);
  });

  /** **Row A-56 at the panel.** What looks like a source in the model's text stays text. */
  it('never turns what the model wrote into a source', async () => {
    const page = await draw({ content: 'Refunds take 30 days [E1] (source: "Refund policy", https://example.test/a).' });
    expect(page.has('a')).toBe(false);
    expect(page.has('[data-testid="message-sources"]')).toBe(false);
    expect(page.text('.words')).toContain('[E1]');
  });

  it('names the sources the server gave, each a way to its article', async () => {
    const page = await draw({ content: 'See the policy.', grounding: 'sourced', citations: [SOURCE] });
    const links = page.page.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0].textContent).toBe('Refund policy');
    expect(links[0].getAttribute('href')).toContain(`id=${ARTICLE}`);
    expect(page.text('[data-testid="message-sources"] li')).toBe('Refund policy Scope › Exceptions aiChat.citation.truncated');
  });

  it('says so when no source was found', async () => {
    const page = await draw({ content: 'Per [E1], yes.', grounding: 'no_sources' });
    expect(page.text('.notice')).toBe('aiChat.grounding.no_sources');
    expect(page.has('a')).toBe(false);
  });

  it('shows what the model wrote as text, never as markup', async () => {
    const page = await draw({ content: '<img src=x onerror=alert(1)><b>bold</b>' });
    expect(page.has('img')).toBe(false);
    expect(page.has('b')).toBe(false);
    expect(page.text('.words')).toBe('<img src=x onerror=alert(1)><b>bold</b>');
  });

  it('keeps what made an answer in a folded part', async () => {
    const page = await draw({ content: 'Partial.' }, { latencyMs: 1234 });
    expect(page.find<HTMLDetailsElement>('[data-testid="message-made"]').open).toBe(false);
    expect(page.text('[data-testid="message-made"] dl')).toBe('aiChat.message.modelmodel-xaiChat.message.promptVersionv3aiChat.message.latency1.2 secs');
    await page.give({ message: said({ model_id: null, prompt_version: null }), latencyMs: undefined });
    expect(page.has('[data-testid="message-made"]')).toBe(false);
  });

  /** The server writes the record into the message for the model; a person reads its name. */
  it('shows what somebody wrote, and the record it was about by its name', async () => {
    const page = await draw({ role: 'user', content: `[record context: entity=contact record_id=${ARTICLE}]\n\nwho is <b>this</b>?`, terminal_state: null, model_id: null });
    expect(page.text('.words')).toBe('who is <b>this</b>?');
    expect(page.text('[data-testid="said-about"]')).toBe(`aiChat.message.about name of ${ARTICLE}`);
    expect(page.find('[data-testid="said-about"] a').getAttribute('href')).toBe(`/xrm/entity/contact/form?id=${ARTICLE}`);
    await page.give({ message: said({ role: 'user', content: 'hello', terminal_state: null }) });
    expect(page.has('[data-testid="said-about"]')).toBe(false);
    expect(page.has('details')).toBe(false);
  });

  it('draws what an action handed back, with the text itself folded beside it', async () => {
    const page = await draw({ role: 'tool', content: JSON.stringify({ items: [{ entity_logicalname: 'account', record_id: ARTICLE, title: 'Acme' }] }), terminal_state: null });
    expect(page.text('[data-testid="answer-found"]')).toContain('Acme');
    expect(page.text('summary')).toBe('aiChat.message.asReceived');
    await page.give({ message: said({ role: 'tool', content: '{"a":1}', terminal_state: null }) });
    expect(page.has('attome-ai-answer')).toBe(false);
    expect(page.text('summary')).toBe('aiChat.message.received');
    expect(page.text('pre')).toBe('{"a":1}');
  });

  /** Regression (C7 browser pass): in an Arabic screen an English sentence is not turned round. */
  it('lets messages, results and sources take their own direction', async () => {
    const page = await draw({ content: 'Hello there.', grounding: 'sourced', citations: [SOURCE] });
    expect(page.find('.words').getAttribute('dir')).toBe('auto');
    expect(page.find('li').getAttribute('dir')).toBe('auto');
    await page.give({ message: said({ role: 'tool', content: 'text', terminal_state: null }) });
    expect(page.find('pre').getAttribute('dir')).toBe('auto');
  });
});
