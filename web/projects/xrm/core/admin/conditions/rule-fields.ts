import type { EntitySchema } from '@attome/xrm';
import { conditionFieldKind } from '@attome/xrm/core/admin/data';
import { targetOf } from '@attome/xrm/core/entity/data';
import type { RuleField } from './rule-value.component';

/** The fields of a record type that a condition can read, by the names people know. Pure. */
export function ruleFields(schema: Pick<EntitySchema, 'fields'> | null | undefined): RuleField[] {
  return (schema?.fields ?? []).flatMap((field): RuleField[] => {
    const kind = conditionFieldKind(field);
    if (!kind) return [];
    const options = field.options as { choices?: string[]; option_labels?: Record<string, string> | null } | null | undefined;
    return [{
      name: field.name, label: field.display_name || field.name, kind,
      choices: options?.choices ?? [], choiceLabels: options?.option_labels, target: kind === 'lookup' ? targetOf(field) : null,
    }];
  });
}
