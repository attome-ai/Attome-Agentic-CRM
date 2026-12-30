import { Injectable, inject } from '@angular/core';
import { LangService, LocalFormat, hijriMonthName } from '@attome/base';
import type { GraphDocNode } from '@attome/xrm/canvas';
import { humanise } from '@attome/xrm/core/admin/data';
import { FieldNames, FieldText } from '@attome/xrm/core/entity/data';
import { scheduleWords } from '@attome/xrm/core/jobs';
import { EntityNames, RecordNames } from '@attome/xrm/core/shipped-names';

import { type StepSetting, appOf, blocksOf } from '../flow-steps';
import { FlowWords, scheduleCode } from '../flow-words';
import { FlowLists, isListed } from './flow-lists';
import { type SpanUnit, lengthOf } from './span-input.component';

type Row = Readonly<Record<string, unknown>>;
const objectOf = (value: unknown): Row | null => (value && typeof value === 'object' && !Array.isArray(value) ? value as Row : null);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** Settings that hold several values, each of which can be named on its own. */
const SEVERAL: ReadonlySet<string> = new Set(['mapping', 'values']);

/** What a step is set to, as people say it, where it is told and not asked for. */
@Injectable()
export class SettingWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly words = inject(FlowWords);
  private readonly lists = inject(FlowLists);
  private readonly entities = inject(EntityNames);
  private readonly records = inject(RecordNames);
  private readonly fields = inject(FieldNames);
  private readonly texts = inject(FieldText);

  /** Every setting that a step has, those of an app's step too. */
  settingsOf(step: Pick<GraphDocNode, 'type' | 'config'>): readonly StepSetting[] { return blocksOf(step, this.lists.apps.all()).flatMap(block => block.all); }

  /** What changed in one setting of a step, a line for each thing. */
  changes(step: Pick<GraphDocNode, 'type' | 'config'>, key: string, before: unknown, after: unknown): string[] {
    const app = appOf(step);
    if (app && key === 'config') {
      const [was, is] = [objectOf(before) ?? {}, objectOf(after) ?? {}];
      return this.keysApart(was, is).flatMap(one => this.changed(app, step, one, was[one], is[one]));
    }
    return this.changed(step.type, step, key, before, after);
  }

  private changed(name: string, step: Pick<GraphDocNode, 'type' | 'config'>, key: string, before: unknown, after: unknown): string[] {
    const setting = this.settingsOf(step).find(one => one.key === key);
    const label = this.words.setting(name, key);
    if (setting && SEVERAL.has(setting.as)) {
      const [was, is] = [objectOf(before) ?? {}, objectOf(after) ?? {}];
      return this.keysApart(was, is).map(one => this.line(this.words.pair(label, humanise(one)), this.source(was[one]), this.source(is[one])));
    }
    const entity = String(step.config?.['entity'] ?? step.config?.['entity_logicalname'] ?? '');
    const said = (value: unknown) => this.of(name, setting, key, value, entity);
    return [this.line(label, said(before), said(after))];
  }

  private keysApart(was: Row, is: Row): string[] { return [...new Set([...Object.keys(was), ...Object.keys(is)])].filter(key => !same(was[key], is[key])); }

  private line(name: string, before: string, after: string): string {
    const how = before === after ? 'other' : !before ? 'set' : !after ? 'dropped' : 'turned';
    return this.lang.translate(`flowDesigner.diff.${how}`, { name, before, after });
  }

  /** Where a value of a mapping is from: "The record", or the value itself. */
  private source(value: unknown): string {
    const { from, value: fixed } = objectOf(value) ?? {};
    const pointer = typeof value === 'string' ? value : from;
    if (pointer === '') return this.lang.translate('flowDesigner.mapping.all');
    if (typeof pointer === 'string' && pointer.startsWith('/')) return this.words.holds(pointer.slice(1).replace(/\//g, '.'));
    return this.plain('', fixed ?? value);
  }

  private plain(key: string, value: unknown): string { return this.texts.of(value, { name: key, type: 'text' }); }

  /** A setting's value; empty when nothing is set. */
  private of(step: string, setting: StepSetting | undefined, key: string, value: unknown, entity: string): string {
    if (value === undefined || value === null || value === '') return '';
    const text = String(value);
    switch (setting?.as) {
      case 'choice': return this.words.choice(step, key, text);
      case 'span': return typeof value === 'number' ? this.words.took(lengthOf(value, (setting.of ?? 'second') as SpanUnit)) : text;
      case 'moment': return this.format.moment(text);
      case 'month': return typeof value === 'number' ? hijriMonthName(value, this.lang.current()) : text;
      case 'type': return this.entities.label(text);
      case 'field': return this.fields.of(entity, text);
      case 'fields': return Array.isArray(value) ? this.format.list(value.map(one => this.fields.of(entity, String(one)))) : text;
      case 'record': return this.records.record(setting.of ?? null, text) ?? '';
      case 'path': return this.words.holds(text);
      case 'schedule': { const code = scheduleCode(value); return code ? scheduleWords(code, this.lang, this.format) : ''; }
      case 'rule': case 'code': return text;
      default: return isListed(setting?.as) ? this.lists.nameOf(setting.as, text) : this.plain(key, value);
    }
  }
}
