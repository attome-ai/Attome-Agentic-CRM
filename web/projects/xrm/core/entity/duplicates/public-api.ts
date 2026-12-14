/**
 * AA14-T6: the record form's duplicate banner and the merge dialog, in their
 * own entry point so a record form's first render does not download them.
 * The base form shows the banner through `DuplicateBannerSlotComponent`,
 * which defers it.
 */
export { DuplicateBannerComponent } from './duplicate-banner/duplicate-banner.component';
export { MergeDialogComponent } from './merge-dialog/merge-dialog.component';
export { MergeUndoBarComponent } from './merge-dialog/merge-undo-bar.component';
