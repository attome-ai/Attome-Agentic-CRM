import type { ModelCommand } from '@attome/xrm/model';

/** What a published agent is counted for each day (`attome_model::kinds::agent::DAILY_CLASSES`). */
export const DAILY_CLASSES = ['record_changes', 'deletes', 'messages', 'external_calls'] as const;
export type DailyClass = (typeof DAILY_CLASSES)[number];

/** The languages an agent can be told to answer in (`attome_ai::agent::object_persona`). */
export const LANGUAGES = ['ar', 'en', 'fr', 'ur', 'hi'] as const;

/** The most actions one agent may have (`attome_model::kinds::agent::MAX_TOOLS`). */
export const MOST_ACTIONS = 64;

/** What other agents hand over and get back, as the text of two JSON Schemas. */
export interface Contract { input: string; output: string }

/** What the designer changes of an agent's definition. */
export interface AgentDraft {
  role: string;
  instructions: string;
  tools: readonly string[];
  /** The policy it works under, and the model that answers; null while there is none. */
  policy: string | null;
  model: string | null;
  /** Empty = the person's own language. */
  language: string;
  /** How much of each it may do in a day; what is missing has no limit. */
  daily: Partial<Record<DailyClass, number>>;
  /** The largest discount it may give, in percent; null = no limit. */
  discount: number | null;
  handoff: Contract | null;
}

/** An agent's definition as the server keeps it. */
export type Definition = Readonly<Record<string, unknown>>;

/** The start of a contract: an object that may hold anything. */
export const EMPTY_CONTRACT = '{\n  "type": "object",\n  "properties": {}\n}';

/** The server wants these in every definition. What counts is the policy, so the page does not ask for them. */
const LIMITS = { max_steps: 20, max_tool_calls: 40, max_tokens: 60000 };

/** `value` when it is an object, else an empty one. */
export function partOf(value: unknown): Definition {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Definition : {};
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');
const numberOf = (value: unknown): number | null => (typeof value === 'number' ? value : null);

/** What the page shows of a definition; one that is missing gives an empty agent. Pure. */
export function agentFrom(doc: unknown): AgentDraft {
  const { role, instructions, tools, policy, ...rest } = partOf(doc);
  const persona = partOf(rest['persona']);
  const limits = partOf(rest['limits']);
  const daily = partOf(limits['daily']);
  const handoff = rest['handoff'] ? partOf(rest['handoff']) : null;
  return {
    role: textOf(role), instructions: textOf(instructions),
    tools: Array.isArray(tools) ? tools.filter((one): one is string => typeof one === 'string') : [],
    policy: textOf(policy) || null, model: textOf(persona['model']) || null, language: textOf(persona['language']),
    daily: Object.fromEntries(DAILY_CLASSES.flatMap(one => (typeof daily[one] === 'number' ? [[one, daily[one]]] : []))),
    discount: numberOf(limits['max_discount_percent']),
    handoff: handoff && { input: JSON.stringify(handoff['input'] ?? {}, null, 2), output: JSON.stringify(handoff['output'] ?? {}, null, 2) },
  };
}

/** The side of the contract that is not a JSON object, or null when both can be saved. Pure. */
export function contractFault(contract: Contract | null): keyof Contract | null {
  if (!contract) return null;
  return (['input', 'output'] as const).find(side => {
    try {
      const value: unknown = JSON.parse(contract[side]);
      return partOf(value) !== value;
    } catch { return true; }
  }) ?? null;
}

/**
 * The commands that make `stored` say what the page says: one for each part, so
 * the server checks the agent as a whole. What the page does not show stays as
 * it is, and a part that was emptied is taken away. Pure.
 */
export function commandsFor(draft: AgentDraft, stored: Definition = {}): ModelCommand[] {
  const { daily: _daily, max_discount_percent: _discount, ...limits } = { ...LIMITS, ...partOf(stored['limits']) } as Record<string, unknown>;
  const { model: _model, language: _language, ...voice } = partOf(stored['persona']);
  const persona = { ...voice, ...(draft.model ? { model: draft.model } : {}), ...(draft.language ? { language: draft.language } : {}) };
  const set = (part: string, value: unknown): ModelCommand => ({ op: 'set', path: `/${part}`, value });
  const setOrDrop = (part: string, value: unknown): ModelCommand[] => {
    if (value) return [set(part, value)];
    return part in stored ? [{ op: 'remove', path: `/${part}` }] : [];
  };
  return [
    set('role', draft.role.trim()),
    set('instructions', draft.instructions),
    set('tools', [...draft.tools]),
    set('limits', {
      ...limits,
      ...(draft.discount === null ? {} : { max_discount_percent: draft.discount }),
      ...(Object.keys(draft.daily).length ? { daily: { ...draft.daily } } : {}),
    }),
    ...setOrDrop('policy', draft.policy),
    ...setOrDrop('persona', Object.keys(persona).length ? persona : null),
    ...setOrDrop('handoff', draft.handoff && { input: JSON.parse(draft.handoff.input) as unknown, output: JSON.parse(draft.handoff.output) as unknown }),
  ];
}

/** The definition once `commandsFor` was carried out. Pure. */
export function after(stored: Definition, commands: readonly ModelCommand[]): Definition {
  const next = { ...stored };
  for (const command of commands) {
    if (command.op === 'set') next[command.path.slice(1)] = command.value;
    if (command.op === 'remove') delete next[command.path.slice(1)];
  }
  return next;
}
