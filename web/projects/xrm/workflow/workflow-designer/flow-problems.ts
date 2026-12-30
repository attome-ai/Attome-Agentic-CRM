import { Injectable, inject } from '@angular/core';
import { LangService, LocalFormat } from '@attome/base';
import { type GraphDoc, type GraphNodeKind, refusalText } from '@attome/xrm/canvas';

import { appOf, askedNow, blocksOf, isMissing } from '../flow-steps';
import { FlowWords } from '../flow-words';
import { FlowLists } from './flow-lists';
import { type PublishProblem, publishProblems } from './publish-check';

/** What is wrong with a flow or one of its steps; a warning does not keep it from being published, but the step will not run. */
export interface FlowProblem { readonly step: string | null; readonly level: 'error' | 'warning'; readonly words: string }

/** What publishing says about settings that are missing; saying it once is enough. */
const OF_SETTINGS: ReadonlySet<string> = new Set(['forEachFlow', 'connector', 'map']);

/** What a flow needs before it can be published and run, in words. */
@Injectable()
export class FlowProblems {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly words = inject(FlowWords);
  private readonly lists = inject(FlowLists);

  of(doc: GraphDoc, kinds: readonly GraphNodeKind[]): FlowProblem[] {
    const refused = publishProblems(doc, kinds);
    const said = new Set(refused.filter(one => OF_SETTINGS.has(one.key)).map(one => one.node));
    return [
      ...refused.map((one): FlowProblem => ({ step: one.node, level: 'error', words: this.sentence(one) })),
      ...doc.nodes.flatMap((node): FlowProblem[] => {
        const apps = this.lists.apps.all();
        const app = appOf(node);
        if (app && apps && !apps.some(one => one.key === app)) return [{ step: node.id, level: 'warning', words: this.say('appMissing', { app }) }];
        const missing = said.has(node.id) ? [] : blocksOf(node, apps).flatMap(({ step, all, config }) => (
          askedNow(step, all, config ?? {}).filter(one => isMissing(one, config ?? {})).map(one => this.words.setting(step, one.key))
        ));
        return missing.length ? [{ step: node.id, level: 'warning', words: this.say('missing', { what: this.format.list(missing) }) }] : [];
      }),
    ];
  }

  private sentence({ key, params = {} }: PublishProblem): string {
    if (key === 'portType') return refusalText(this.lang, { key: 'graphCanvas.refuse.type', types: { from: params['from'], to: params['to'] } });
    return this.say(key, key === 'required' ? { what: this.words.takes(params['port']) } : params);
  }

  private say(key: string, params?: Record<string, string>): string { return this.lang.translate(`flowDesigner.problem.${key}`, params); }
}
