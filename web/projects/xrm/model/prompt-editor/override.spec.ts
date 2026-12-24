import { describe, expect, it } from 'vitest';
import { emptyOverride, overrideCommands, overrideFromDoc } from './override';

describe('the own texts of a prompt', () => {
  it('are written back as they were read, with their share of the people', () => {
    const draft = overrideFromDoc('o1', 'h1', { prompt: 'record.summarize', sections: [{ name: 'tone', text: 'Be brief.' }], rollout: { share: 20 } });
    expect(draft).toEqual({ id: 'o1', baseHash: 'h1', sections: [{ name: 'tone', text: 'Be brief.' }], share: 20 });
    expect(overrideCommands('record.summarize', draft)).toEqual([
      { op: 'set', path: '/prompt', value: 'record.summarize' },
      { op: 'set', path: '/sections', value: [{ name: 'tone', text: 'Be brief.' }] },
      { op: 'set', path: '/rollout', value: { share: 20 } },
    ]);
  });

  it('leave out what is empty, and say nothing of the people when they are for everybody', () => {
    const draft = { ...emptyOverride(), sections: [{ name: 'tone', text: 'Warm.' }, { name: 'more', text: ' ' }] };
    expect(overrideCommands('text.translate', draft)).toEqual([
      { op: 'set', path: '/prompt', value: 'text.translate' },
      { op: 'set', path: '/sections', value: [{ name: 'tone', text: 'Warm.' }] },
    ]);
  });

  it('stay between one and a hundred of a hundred people', () => {
    const share = (value: number) => { const last = overrideCommands('p', { ...emptyOverride(), id: 'o1', share: value }).at(-1); return last?.op === 'set' ? last.value : null; };
    expect([0, 33.4, 250].map(share)).toEqual([{ share: 1 }, { share: 33 }, { share: 100 }]);
  });
});
