import { apiErrorOf } from '@attome/base';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { of, throwError } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { AiPlaygroundComponent } from './ai-playground.component';

const SAY = 'actions/agent.playground_complete/invoke';
const answered = (reply: string) => of({ status: 'completed', result: { reply }, provenance: { model_id: 'qwen3' } });

async function open(answer: unknown = answered('Hello, I am Reception.'), agents: unknown[] = [{ id: 'a-1' }]) {
  const stub = adminPage('/api/v1/', { 'post query/execute': of({ data: { records: agents } }), [`post ${SAY}`]: answer });
  const page = await openInTest(AiPlaygroundComponent);
  const choose = async () => { page.part(RecordPickerComponent, '.with').value.set('a-1'); await page.settle(); };
  const asked = () => stub.sent.filter(([, path]) => path === SAY).map(([, , body]) => (body as { args: unknown }).args);
  return { ...stub, ...page, choose, asked };
}

describe('Playground', () => {
  it('sends one message to the chosen agent and shows who said what', async () => {
    const page = await open();
    expect(page.find<HTMLButtonElement>('[data-send]').disabled).toBe(true);
    await page.choose();
    await page.type('[data-message]', '  Who are you? ');
    await page.submit('form');
    expect(page.asked()).toEqual([{ agent_id: 'a-1', message: 'Who are you?' }]);
    expect(page.text('[data-who="you"]')).toContain('Who are you?');
    expect(page.text('[data-who="agent"]')).toContain('Hello, I am Reception.');
    expect(page.text('[data-who="agent"]')).toContain('qwen3');
    await page.press('[data-clear]');
    expect(page.has('[data-who]')).toBe(false);
  });

  it('offers something to ask', async () => {
    const page = await open();
    await page.choose();
    await page.press('[data-idea="help"]');
    expect(page.find<HTMLTextAreaElement>('[data-message]').value).toBe('aiPlayground.ideas.help');
  });

  it('sends with Enter, but not in the middle of a word or with Shift', async () => {
    const page = await open();
    await page.choose();
    await page.type('[data-message]', 'Hello');
    const field = page.find('[data-message]');
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }));
    expect(page.asked()).toEqual([]);
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(page.asked()).toHaveLength(1);
  });

  it('tells an answer apart from a refusal, an empty one and a failure', async () => {
    for (const [answer, words] of [
      [of({ status: 'approval_required' }), 'aiPlayground.approval'], [answered(' '), 'aiPlayground.empty'],
      [throwError(() => apiErrorOf(503, { error: 'unavailable', message: 'x' }, null)), 'words for the error'],
    ] as const) {
      const page = await open(answer);
      await page.choose();
      await page.type('[data-message]', 'Hello');
      await page.submit('form');
      expect(page.text('[data-who="refused"]')).toContain(words);
      expect(page.has('[data-who="agent"]')).toBe(false);
      page.fixture.destroy();
      const { TestBed } = await import('@angular/core/testing');
      TestBed.resetTestingModule();
    }
  });

  it('leads to a new agent while there is none', async () => {
    const page = await open(undefined, []);
    expect(page.find('base-message a').getAttribute('href')).toBe('/xrm/entity/ai_agent/form');
  });
});
