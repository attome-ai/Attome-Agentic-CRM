/*
 * @attome/xrm/core/query/parts — what every page shares that has a query made
 * by choosing (the query builder, the view editor, the report builder): the
 * query as a page holds it, choosing its columns, and showing its result.
 */
export { AddColumnComponent, columnField, everyRecordColumns } from './add-column.component';
export type { ColumnField } from './add-column.component';
export { ResultTableComponent } from './result-table.component';
export type { ResultColumn } from './result-table.component';
export { QueryColumns } from './query-columns';
export {
  BUILDER_FUNCS, DATE_BUCKETS, aliasesOf, buildSpec, emptyState, stateFromFilter, stateFromSpec, totalsOf,
} from './query-spec';
export type { BuilderAggregate, BuilderFunc, BuilderGroup, BuilderState, DateBucket } from './query-spec';
