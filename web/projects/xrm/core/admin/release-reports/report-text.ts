import { Injectable, inject } from '@angular/core';
import { LangService, LocalFormat } from '@attome/base';
import { type ReportItem, definitionKind, humanise } from '@attome/xrm/core/admin/data';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';

/** What an item is about, without its record. */
export type Described = Pick<ReportItem, 'kind' | 'entity_logicalname' | 'field_logicalname' | 'object_kind' | 'detail'>;

const BREAKING = ['renamed', 'removed', 'type'];
const ADJUSTED = ['deactivated', 'renamed_reference'];

/** The changes a release is named after: `0.1.2: product/sales/0034-tax, …` holds a version and one address each. Pure. */
export function changesOf(release: string): { version: string; changes: { scope: string; name: string }[] } {
  const at = release.indexOf(': ');
  const rest = at < 0 ? release : release.slice(at + 2);
  return {
    version: at < 0 ? '' : release.slice(0, at),
    changes: rest.split(/,\s*/).filter(Boolean).map(ref => {
      const parts = ref.split('/');
      return { scope: parts.length > 1 ? parts[parts.length - 2] : '', name: humanise((parts.at(-1) ?? ref).replace(/^\d+-/, '')) };
    }),
  };
}

/** Release reports in words. An item's `detail` holds counts and names, never what a record says. */
@Injectable({ providedIn: 'root' })
export class ReportWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly types = inject(EntityNames);
  private readonly fields = inject(FieldNames);

  /** `Fulfilment menu`, or `Sales pipelines and 3 more`. */
  release(release: string): string {
    const { changes } = changesOf(release);
    const more = changes.length - 1;
    const first = changes[0]?.name ?? release;
    return more > 0 ? this.lang.translate('releaseReport.andMore', { name: first, count: more, n: this.format.number(more) }) : first;
  }

  /** One sentence that says what happened. */
  sentence(item: Described): string {
    const detail = item.detail ?? {};
    const word = (key: string): string => {
      const value = detail[key];
      return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
    };
    const count = Number(['archived', 'nulled', 'records', 'rows', 'count', 'empty'].map(word).find(Boolean) ?? 0);
    const field = item.field_logicalname ? this.fields.of(item.entity_logicalname, item.field_logicalname) : '';
    const type = (code: string) => {
      const name = this.lang.translate(`fieldTypes.${code}`);
      return name.startsWith('fieldTypes.') ? humanise(code) : name;
    };
    const change = word('change');
    const values = {
      count, n: this.format.number(count), field, type: this.types.label(item.entity_logicalname), kind: item.object_kind ? definitionKind(this.lang, item.object_kind) : '',
      name: word('name') || word('rule'), value: word('value'), from: type(word('from')), to: type(word('to')), new: word('to') && humanise(word('to')),
    };
    const say = (key: string) => this.lang.translate(`releaseReport.text.${key}`, values);
    switch (item.kind) {
      case 'conflict': return say(field ? 'conflict' : 'conflict_rule');
      case 'customisation_affected': return say(change === 'renamed' ? 'customisation_renamed' : 'customisation_removed');
      case 'breaking_api_change': return say(`breaking_${BREAKING.includes(change) ? change : 'other'}`);
      case 'customer_object_adjusted': return `${say('customer_object')} ${say(ADJUSTED.includes(change) ? change : 'adjusted')}`;
      case 'customer_object_removed': return `${say('customer_object')} ${say('taken_out')}`;
      case 'conversion_nulled': case 'field_deleted': case 'choice_removed_in_use': case 'required_empty': return say(item.kind);
      default: return say('unknown');
    }
  }

  /** A value as text. */
  value(value: unknown): string {
    if (value === null || value === undefined || value === '') return this.lang.translate('releaseReport.empty');
    if (typeof value === 'boolean') return this.lang.translate(value ? 'ui.yes' : 'ui.no');
    if (typeof value === 'number') return this.format.number(value);
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
}
