import { Injectable, inject } from '@angular/core';
import { LangService, LocalFormat } from '@attome/base';
import type { Tone } from '@attome/base/ui';
import { type GraphDoc, type GraphDocNode, type GraphNodeKind, type NodeWords, ON_ERROR_PORT, edgeKey } from '@attome/xrm/canvas';
import { appName, humanise } from '@attome/xrm/core/admin/data';
import { scheduleWords } from '@attome/xrm/core/jobs';
import { EntityNames } from '@attome/xrm/core/shipped-names';

import { NODE_TYPES, STEP_ICONS, appOf } from './flow-steps';

const RUNS: Record<string, Tone> = {
  queued: 'neutral', running: 'info', waiting: 'info', paused: 'warning', completed: 'good', failed: 'danger', cancelled: 'neutral',
};
const STEPS: Record<string, Tone> = {
  pending: 'neutral', ready: 'neutral', running: 'info', waiting: 'info', succeeded: 'good', completed: 'good', failed: 'danger', skipped: 'neutral', cancelled: 'neutral',
};
/** The ways out of a step that say something; any other one is simply what comes next. */
const WAYS = new Set(['true', 'false', 'approved', 'rejected', 'found', 'none', 'event', 'timeout', 'matched', 'unmatched', ON_ERROR_PORT]);
/** The most names a card writes out. */
const FEW = 3;

type Config = Readonly<Record<string, unknown>>;
type Step = Pick<GraphDocNode, 'type' | 'config'>;

/** A schedule trigger's times as `scheduleWords` reads them, or null when there are none yet. Pure. */
export function scheduleCode(schedule: unknown): string | null {
  const { every_minutes: every, daily_at: at, weekdays, cron } = (schedule && typeof schedule === 'object' ? schedule : {}) as Record<string, unknown>;
  if (typeof cron === 'string' && cron.trim()) return cron;
  if (typeof every === 'number') return `every ${every} min`;
  if (typeof at !== 'string' || !/^\d{1,2}:\d{2}$/.test(at)) return null;
  const [hour, minute] = at.split(':').map(Number);
  return `${minute} ${hour} * * ${Array.isArray(weekdays) && weekdays.length && weekdays.length < 7 ? weekdays.join(',') : '*'}`;
}

/** Flows in words: what a step does and what it is about, where a run stands, and the drawing's cards and lines. */
@Injectable({ providedIn: 'root' })
export class FlowWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly entities = inject(EntityNames);

  run(state: string): string { return state in RUNS ? this.lang.translate(`flowWords.runs.${state}`) : humanise(state); }
  runTone(state: string): Tone { return RUNS[state] ?? 'neutral'; }
  step(state: string): string { return state in STEPS ? this.lang.translate(`flowWords.steps.${state}`) : humanise(state); }
  stepTone(state: string): Tone { return STEPS[state] ?? 'neutral'; }

  /** What a step does: "Add a record"; a step of an app goes by its own name. */
  does(step: Step): string {
    const app = appOf(step);
    return app ? this.said(`workflowStep.${app}`, humanise(app.split('.').at(-1) ?? app)) : this.said(`workflowNodeType.${step.type}`, humanise(step.type));
  }

  /** The app that brings a step: "Marketing". */
  app(step: string): string { return appName(step.split('.')[0], this.lang); }

  /** In a sentence, what a step of its kind is for. */
  explains(step: Step): string { return this.said(`flowSteps.explains.${appOf(step) ?? step.type}`, ''); }

  /** What a step is about, as far as its settings say it: a record type, how long, another flow. */
  about(step: Step): string {
    const config = step.config ?? {};
    const app = appOf(step);
    if (app) return this.app(app);
    switch (step.type) {
      case 'trigger': return this.start(config);
      case 'condition': return this.test(config);
      case 'send_notification': return text(config['subject']);
      case 'wait': return text(config['resume_at']) ? this.format.moment(text(config['resume_at'])) : this.span(config['delay_seconds']);
      case 'webhook': return text(config['url']).replace(/^https?:\/\//, '');
      case 'join': return this.choice('join', 'mode', text(config['mode']) || 'all');
      case 'map': return this.few(Object.keys(objectOf(config['mapping'])).map(humanise));
      case 'route': return this.few(Array.isArray(config['routes']) ? config['routes'].map(String) : []);
      default: {
        const type = text(config['entity']) || text(config['entity_logicalname']);
        const other = text(config['definition_logicalname']) || text(config['action']) || text(config['system']);
        return type ? this.entities.label(type) : humanise(other.split('.').at(-1) ?? other);
      }
    }
  }

  /** "Add a record: Lead". */
  name(step: Step): string {
    const about = this.about(step);
    return about ? this.pair(this.does(step), about) : this.does(step);
  }

  /** Two things, the second one saying more about the first. */
  pair(step: string, about: string): string { return this.lang.translate('flowWords.named', { step, about }); }
  /** What a step would do, over what it would do it with: "What it would write". */
  would(how: 'writes' | 'sends' | 'handsOn'): string { return this.lang.translate(`flowDesigner.try.${how}`); }
  /** "New → Won". */
  turned(before: string, after: string): string { return this.lang.translate('flowWords.turned', { before, after }); }
  /** Several names as one text: "the record, what happened and when". */
  together(names: readonly string[]): string { return this.format.list(names); }

  /** Every step of a flow by its id; one whose name another one has too gets a number. */
  names(doc: GraphDoc): ReadonlyMap<string, string> {
    const taken = new Map<string, number>();
    return new Map(doc.nodes.map(node => {
      const name = this.name(node);
      const n = (taken.get(name) ?? 0) + 1;
      taken.set(name, n);
      return [node.id, n > 1 ? this.lang.translate('flowWords.numbered', { name, n: this.format.number(n) }) : name];
    }));
  }

  /** What stands on a step's card. */
  readonly card = (step: Step): NodeWords => ({ name: this.does(step), about: this.about(step), icon: STEP_ICONS[step.type] ?? 'las la-cube' });

  /** How long something took. */
  took(ms: number): string {
    if (ms < 1000) return this.format.number(Math.max(0, Math.round(ms)), { style: 'unit', unit: 'millisecond' });
    if (ms < 60_000) return this.format.number(Math.round(ms / 100) / 10, { style: 'unit', unit: 'second' });
    return this.format.duration(ms);
  }

  /** The kinds of steps with their ways in and out in words; `labelled` writes these beside the dots where there are several. */
  kinds(labelled = false): GraphNodeKind[] {
    return NODE_TYPES.map(kind => ({
      ...kind, label: this.does({ type: kind.type }), errorTitle: this.way(ON_ERROR_PORT),
      inputs: kind.inputs.map(port => ({ ...port, title: this.takes(port.name), label: labelled && kind.inputs.length > 1 ? this.takes(port.name) : undefined })),
      outputs: kind.outputs.map(port => ({ ...port, title: this.way(port.name), label: labelled && kind.outputs.length > 1 ? this.way(port.name) : undefined })),
    }));
  }

  /** What each line of a drawing means, where it means more than "next". */
  ways(doc: GraphDoc, which: (port: string) => boolean = () => true): Record<string, string> {
    return Object.fromEntries(doc.edges.filter(edge => WAYS.has(edge.from_port) && which(edge.from_port)).map(edge => [edgeKey(edge), this.way(edge.from_port)]));
  }

  /** A way out of a step: "Yes", "When it fails". */
  way(port: string): string { return this.lang.translate(WAYS.has(port) ? `flowWords.ways.${port}` : 'flowWords.goesOn'); }

  /** Whether a way out says more than "next". */
  isWay(port: string): boolean { return WAYS.has(port); }

  /** What a step takes at one of its ways in: "The record". */
  takes(port: string): string { return this.said(`flowSteps.takes.${port}`, this.lang.translate('flowWords.comesIn')); }

  /** A name in what a step hands on: "The fields that changed". */
  holds(name: string): string { return this.said(`flowSteps.holds.${name}`, humanise(name)); }

  // A setting is named by its step (the app's own key for a step of an app), or as it is called everywhere.
  setting(step: string, key: string): string { return this.said(`flowSteps.ask.${step}.${key}`, this.said(`flowSteps.ask.any.${key}`, humanise(key))); }
  hint(step: string, key: string): string { return this.said(`flowSteps.hint.${step}.${key}`, this.said(`flowSteps.hint.any.${key}`, '')); }
  choice(step: string, key: string, value: string): string { return this.said(`flowSteps.is.${step}.${key}.${value}`, value); }

  /** "3 days"; nothing for no time at all. */
  span(seconds: unknown): string { return typeof seconds === 'number' && seconds > 0 ? this.took(seconds * 1000) : ''; }

  /** What starts a flow: "Lead added", "Every day at 09:00". */
  private start(config: Config): string {
    const how = text(config['trigger_type']) || 'manual';
    if (how === 'schedule') {
      const code = scheduleCode(config['schedule']);
      return code ? scheduleWords(code, this.lang, this.format) : this.lang.translate('flowWords.starts.schedule');
    }
    const type = text(config['entity_logicalname']);
    return this.said(`flowWords.starts.${how}`, humanise(how), { type: type ? this.entities.label(type) : this.lang.translate('flowWords.aRecord') });
  }

  private test(config: Config): string {
    if (typeof config['expression'] === 'string') return config['expression'];
    const op = text(config['op']) || 'eq';
    const value = config['value'];
    if (config['field'] === undefined && value === undefined) return '';
    const words = [humanise(text(config['field']).split('.').at(-1) ?? '') || this.lang.translate('flowWords.comesIn'), this.choice('condition', 'op', op)];
    return (op === 'truthy' ? words : [...words, typeof value === 'string' ? humanise(value) : JSON.stringify(value) ?? '']).join(' ').trim();
  }

  private few(names: readonly string[]): string { return names.length > FEW ? `${this.format.list(names.slice(0, FEW))} …` : this.format.list(names); }

  /** The words of a key, or what stands in for them. */
  private said(key: string, otherwise: string, params?: Record<string, string>): string {
    const words = this.lang.translate(key, params);
    return !words || words === key ? otherwise : words;
  }
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const objectOf = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});
