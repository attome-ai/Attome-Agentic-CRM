import { describe, expect, it } from 'vitest';

import { EMPTY_CONTRACT, after, agentFrom, commandsFor, contractFault } from './agent-draft';

const STORED = {
  role: 'an assistant who sorts requests', instructions: 'Read it, then choose a queue.', tools: ['record.get'], identity: { run_as: 'service' }, channels: ['web'],
  limits: { max_steps: 5, max_tool_calls: 9, max_tokens: 1000, max_discount_percent: 10, daily: { deletes: 3 } },
  policy: 'p1', persona: { model: 'm1', language: 'ar', temperature: 0.2 },
};
const paths = (commands: ReturnType<typeof commandsFor>) => commands.map(one => (one.op === 'set' || one.op === 'remove' ? `${one.op} ${one.path}` : one.op));

describe('An agent’s definition', () => {
  it('is read into the page', () => {
    expect(agentFrom(STORED)).toEqual({
      role: 'an assistant who sorts requests', instructions: 'Read it, then choose a queue.', tools: ['record.get'], policy: 'p1', model: 'm1', language: 'ar', daily: { deletes: 3 }, discount: 10, handoff: null,
    });
    expect(agentFrom(null)).toEqual({ role: '', instructions: '', tools: [], policy: null, model: null, language: '', daily: {}, discount: null, handoff: null });
  });

  // regression: saving here dropped the largest discount, which the page did not show.
  it('comes back the same when nothing was changed', () => {
    const commands = commandsFor(agentFrom(STORED), STORED);
    expect(paths(commands)).toEqual(['set /role', 'set /instructions', 'set /tools', 'set /limits', 'set /policy', 'set /persona']);
    expect(after(STORED, commands)).toEqual(STORED);
  });

  it('gets the limits the server wants, although the page does not ask for them', () => {
    expect(after({}, commandsFor(agentFrom(null)))).toEqual({ role: '', instructions: '', tools: [], limits: { max_steps: 20, max_tool_calls: 40, max_tokens: 60000 } });
  });

  // regression: a policy or a model that was cleared stayed.
  it('loses what was emptied, once', () => {
    const { persona: _, ...plain } = STORED;
    const emptied = { ...agentFrom(STORED), policy: null, model: null, language: '', daily: {}, discount: null };
    const commands = commandsFor(emptied, STORED);
    expect(paths(commands)).toContain('remove /policy');
    const next = after(STORED, commands);
    expect(next).toEqual({ ...plain, policy: undefined, limits: { max_steps: 5, max_tool_calls: 9, max_tokens: 1000 }, persona: { temperature: 0.2 } });
    expect(paths(commandsFor(emptied, next))).not.toContain('remove /policy');
  });

  it('takes work from other agents only with two JSON objects', () => {
    const given = { input: { type: 'object' }, output: { type: 'object', required: ['risk'] } };
    const draft = agentFrom({ handoff: given });
    expect(commandsFor(draft, { handoff: given }).at(-1)).toEqual({ op: 'set', path: '/handoff', value: given });
    expect(commandsFor({ ...draft, handoff: null }, { handoff: given }).at(-1)).toEqual({ op: 'remove', path: '/handoff' });
    expect([null, { input: EMPTY_CONTRACT, output: EMPTY_CONTRACT }, { input: '{', output: '{}' }, { input: '{}', output: '[]' }].map(contractFault)).toEqual([null, null, 'input', 'output']);
  });
});
