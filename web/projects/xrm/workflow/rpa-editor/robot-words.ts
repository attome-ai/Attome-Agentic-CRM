import type { LangService } from '@attome/base';

/** One step of an `integration.rpa` node, as the browser service runs it. */
export interface RpaStep {
  kind: string;
  url?: string;
  selector?: string;
  value?: string;
  key?: string;
}

/** What a step needs to know. */
export type RobotPart = 'url' | 'selector' | 'value' | 'key';
/** The kinds of steps a robot can take, each with what it needs to know. */
export const ROBOT_STEPS: Readonly<Record<string, readonly RobotPart[]>> = {
  goto: ['url'], click: ['selector'], fill: ['selector', 'value'], press: ['selector', 'key'], wait_for: ['selector'], text: ['selector'], screenshot: [],
};
const SECRET = /^\{\{secret:(.+)\}\}$/;

/** A step in words: "Click #save". Pure. */
export function describeStep(lang: Pick<LangService, 'translate'>, { kind, url = '', selector = '', value = '', key = '' }: RpaStep): string {
  if (!(kind in ROBOT_STEPS)) return kind;
  const secret = SECRET.exec(value)?.[1];
  return lang.translate(`rpaEditor.says.${secret && kind === 'fill' ? 'secret' : kind}`, { url, selector, value: secret ?? value, key });
}
