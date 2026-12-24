import { Injectable, inject } from '@angular/core';
import { LangService, LocalFormat } from '@attome/base';
import type { Tone } from '@attome/base/ui';
import { type GraphDoc, type GraphNodeKind, edgeKey } from '@attome/xrm/canvas';
import { humanise } from '@attome/xrm/core/admin/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';

import { NODE_TYPES } from './services/workflow-admin.service';

const RUNS: Record<string, Tone> = {
  queued: 'neutral', running: 'info', waiting: 'info', paused: 'warning', completed: 'good', failed: 'danger', cancelled: 'neutral',
};
const STEPS: Record<string, Tone> = {
  pending: 'neutral', ready: 'neutral', running: 'info', waiting: 'info', succeeded: 'good', completed: 'good', failed: 'danger', skipped: 'neutral', cancelled: 'neutral',
};
/** The ways out of a step that say something; any other one is simply what comes next. */
const WAYS = new Set(['true', 'false', 'approved', 'rejected', 'found', 'none', 'event', 'timeout', 'on_error']);
/** The settings that say what a step is about, besides its record type. */
const ABOUT = ['definition_logicalname', 'handler', 'action', 'system'];

/** Flows in words: what a step does, where a run stands, and the drawing for somebody who only reads it. */
@Injectable({ providedIn: 'root' })
export class FlowWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly entities = inject(EntityNames);

  run(state: string): string { return state in RUNS ? this.lang.translate(`flowWords.runs.${state}`) : humanise(state); }
  runTone(state: string): Tone { return RUNS[state] ?? 'neutral'; }
  step(state: string): string { return state in STEPS ? this.lang.translate(`flowWords.steps.${state}`) : humanise(state); }
  stepTone(state: string): Tone { return STEPS[state] ?? 'neutral'; }

  type(type: string): string { return NODE_TYPES.some(one => one.type === type) ? this.lang.translate(`workflowNodeType.${type}`) : humanise(type); }

  /** What a step is about: a record type, another flow, a system. */
  about(config: Readonly<Record<string, unknown>> | undefined): string {
    const type = config?.['entity'] ?? config?.['entity_logicalname'];
    if (typeof type === 'string' && type) return this.entities.label(type);
    const other = ABOUT.map(key => config?.[key]).find(value => typeof value === 'string' && value) as string | undefined;
    return other ? humanise(other.split('.').at(-1) ?? other) : '';
  }

  /** "Add a record: Lead". */
  name(node: { type: string; config?: Readonly<Record<string, unknown>> }): string {
    const about = this.about(node.config);
    return about ? this.lang.translate('flowWords.named', { step: this.type(node.type), about }) : this.type(node.type);
  }

  /** How long something took. */
  took(ms: number): string {
    if (ms < 1000) return this.format.number(Math.max(0, Math.round(ms)), { style: 'unit', unit: 'millisecond' });
    if (ms < 60_000) return this.format.number(Math.round(ms / 100) / 10, { style: 'unit', unit: 'second' });
    return this.format.duration(ms);
  }

  /** The kinds of steps for a drawing that is only looked at: their names in words, their connections as plain dots. */
  drawn(): GraphNodeKind[] {
    return NODE_TYPES.map(kind => ({
      ...kind, label: this.type(kind.type),
      inputs: kind.inputs.map(port => ({ ...port, title: this.lang.translate('flowWords.comesIn') })),
      outputs: kind.outputs.map(port => ({ ...port, title: WAYS.has(port.name) ? this.way(port.name) : this.lang.translate('flowWords.goesOn') })),
    }));
  }

  /** What each line of a drawing means, where it means more than "next". */
  ways(doc: GraphDoc): Record<string, string> {
    return Object.fromEntries(doc.edges.filter(edge => WAYS.has(edge.from_port)).map(edge => [edgeKey(edge), this.way(edge.from_port)]));
  }

  private way(port: string): string { return this.lang.translate(`flowWords.ways.${port}`); }
}
