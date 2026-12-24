import { Injectable, inject } from '@angular/core';
import { LangService, LocalFormat } from '@attome/base';
import { FieldSchema, choiceText } from '@attome/xrm';
import { FieldText, fieldShape, targetOf } from '@attome/xrm/core/entity/data';
import { ListCondition, conditionKind, needsNoValue } from '@attome/xrm/core/entity/shared';

/** The comparisons there are words for ("more than {value}"). */
const SAID = new Set([
  'contains', 'starts_with', 'ends_with', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'after', 'before', 'later', 'earlier', 'under', 'above',
]);
/** The same comparisons, said of a day. */
const OF_DAYS: Readonly<Record<string, string>> = { gte: 'after', lte: 'before', gt: 'later', lt: 'earlier' };
/** What a saved filter means for whoever looks, on the day they look. */
const MOVING: Readonly<Record<string, string>> = {
  '@me': 'me', '@my_team': 'my_team', '@my_unit': 'my_unit', '@today': 'today', '@this_month': 'this_month',
};

/** A condition as a person says it: "Stage" and "Open or Proposal", "Amount" and "over 10,000". */
@Injectable({ providedIn: 'root' })
export class ConditionWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly values = inject(FieldText);

  of(condition: ListCondition, field: FieldSchema | undefined): { name: string; text: string } {
    return { name: field?.display_name || choiceText(condition.field, null, 'en'), text: this.text(condition, field) };
  }

  private text(condition: ListCondition, field: FieldSchema | undefined): string {
    const operator = condition.saved?.op ?? condition.operator ?? '';
    if (needsNoValue(operator)) return this.say(operator);
    const value = this.value(condition.saved?.value ?? condition.value, field);
    const ofDays = field && ['day', 'moment'].includes(conditionKind(field));
    const word = (ofDays && OF_DAYS[operator]) || operator;
    return SAID.has(word) ? this.say(word, { value, to: this.value(condition.valueTo, field) }) : value;
  }

  private value(value: unknown, field: FieldSchema | undefined): string {
    if (value === null || value === undefined) return '';
    if (Array.isArray(value)) return this.format.list(value.map(one => this.value(one, field)), true);
    const token = String(value);
    if (token in MOVING) return this.say(MOVING[token]);
    const days = /^@(last|next)_n_days\((\d+)\)$/.exec(token);
    if (days) return this.say(days[1] === 'last' ? 'daysAgo' : 'daysAhead', { count: Number(days[2]), n: this.format.number(Number(days[2])) });
    if (!field) return token;
    // Which currency an amount is in depends on the record.
    if (conditionKind(field) === 'number') return this.format.number(Number(value)) || String(value);
    return this.values.of(value, { ...fieldShape(field), target: targetOf(field) });
  }

  private say(key: string, values?: Record<string, string | number>): string { return this.lang.translate(`recordList.says.${key}`, values); }
}
