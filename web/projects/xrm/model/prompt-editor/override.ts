import type { ModelCommand } from '../model.service';

/** One text of the deployment's own, added after the one a prompt came with. */
export interface OverrideSection {
  name: string;
  text: string;
}

/** The deployment's own texts for one prompt, as the page edits them. */
export interface OverrideDraft {
  /** The override object, once it exists. */
  id: string | null;
  baseHash: string;
  sections: OverrideSection[];
  /** 1 to 100: how many of a hundred people get the texts. */
  share: number;
}

export function emptyOverride(): OverrideDraft {
  return { id: null, baseHash: '', sections: [], share: 100 };
}

/** Reads an override document into the editor. Pure. */
export function overrideFromDoc(id: string, hash: string, doc: unknown): OverrideDraft {
  const d = (doc ?? {}) as { sections?: { name?: unknown; text?: unknown }[]; rollout?: { share?: unknown } };
  const text = (value: unknown): string => (typeof value === 'string' ? value : '');
  return {
    id, baseHash: hash,
    sections: Array.isArray(d.sections) ? d.sections.map(one => ({ name: text(one.name), text: text(one.text) })) : [],
    share: typeof d.rollout?.share === 'number' ? d.rollout.share : 100,
  };
}

/** The commands that make an override's document match the editor; empty texts are left out. Pure. */
export function overrideCommands(prompt: string, draft: OverrideDraft): ModelCommand[] {
  const commands: ModelCommand[] = [
    { op: 'set', path: '/prompt', value: prompt },
    { op: 'set', path: '/sections', value: draft.sections.filter(one => one.text.trim()).map(one => ({ name: one.name.trim(), text: one.text.trim() })) },
  ];
  const share = Math.max(1, Math.min(100, Math.round(draft.share)));
  if (share < 100 || draft.id) commands.push({ op: 'set', path: '/rollout', value: { share } });
  return commands;
}
