// The editor of a condition on one record (all of, any of, groups in groups),
// shared by the rules and by the page designer. An entry point of its own so
// that neither pulls in the other (D-314).
export { ConditionGroupComponent, MAX_CONDITION_DEPTH } from './condition-group.component';
export type { ConditionGroup } from './condition-group.component';
export { RuleValueComponent, scalarFromInput } from './rule-value.component';
export type { RuleField } from './rule-value.component';
export { ruleFields } from './rule-fields';
