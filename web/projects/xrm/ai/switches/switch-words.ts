import { Injectable, inject } from '@angular/core';
import { LangService } from '@attome/base';
import { actionWords } from '@attome/xrm/core/shipped-names';

import { publishedAgents } from '../words';

/** One agent, or one thing the assistant can do, that somebody switched (`scope_switch::ScopeSwitchView`). */
export interface ScopeSwitch {
  scope_kind: string;
  scope_key: string;
  enabled: boolean;
  cause: string;
  reason: string | null;
  changed_by: string | null;
  changed_at: string;
}

/** What is not switched by a person has a reason of its own. */
const CAUSES = new Set(['budget', 'quality', 'injection', 'departure']);
const KINDS = new Set(['agent', 'tool', 'model', 'provider', 'channel']);

/** What was switched, and why, in words. A page brings its own, so that the names of its agents are of now. */
@Injectable()
export class SwitchWords {
  private readonly lang = inject(LangService);
  readonly agents = publishedAgents();

  say(key: string, values?: Record<string, string | number>): string { return this.lang.translate(`aiSwitches.${key}`, values); }

  what({ scope_kind, scope_key }: Pick<ScopeSwitch, 'scope_kind' | 'scope_key'>): string {
    if (scope_kind === 'tool') return actionWords(scope_key);
    return scope_kind === 'agent' ? this.agents.name(scope_key) : scope_key;
  }

  kind(kind: string): string { return KINDS.has(kind) ? this.say(`kinds.${kind}`) : kind; }

  why({ cause, reason }: Pick<ScopeSwitch, 'cause' | 'reason'>): string { return CAUSES.has(cause) ? this.say(`causes.${cause}`) : (reason ?? ''); }
}
