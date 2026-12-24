/*
 * @attome/xrm/core/entity/list — records of one type in a list.
 *
 * `ListQuery` is what a list shows (view, conditions, search, order), and
 * `xrm-record-table` draws it; the toolbar, the "New" button and "More" stand
 * around it on a record type's page (core/entity/list-page), and the other
 * ways to draw the same records (core/entity/views) read the same
 * `ListQuery`. `attome-metadata-list` is the small one, for a tab of a record.
 */
export { EntityListComponent } from './entity-list.component';
export { RecordTableComponent } from './record-table.component';
export { ListQuery, VIEW_KINDS, WHOLE_LIST } from './list-query';
export { answerOf } from './list-answer';
export type { ListAnswer } from './list-answer';
export type { ReturnedQuery } from './list-query';
export type { ListAddress, ListOrder } from './list-address';
export { ListToolbarComponent } from './list-toolbar.component';
export { ConditionsComponent } from './conditions.component';
export { ConditionWords } from './condition-words';
export { COMPARISONS, RightConditionWords, RightConditionsComponent } from './right-conditions.component';
export type { Caller, Comparison, RightCondition } from './right-conditions.component';
export { ListToolsComponent } from './list-tools.component';
export { ListExport } from './list-export';
export { NewRecordComponent } from './new-record.component';
export { LiveBarComponent } from './live-bar.component';
export { EmptyStateComponent } from './empty-state.component';
export { ListCellComponent } from './list-cell.component';
export { CellText } from './cell-text';
export { cardParts } from './list-cards.component';
export type { CardParts } from './list-cards.component';
export { isInactive, isLate, isMadeHeading, isTechnical, listColumns, listRecord } from './list-columns';
export type { ListColumn } from './list-columns';
export { ImageThumbComponent } from './field/image-thumb/image-thumb.component';
