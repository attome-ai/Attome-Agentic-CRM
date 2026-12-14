/*
 * @attome/xrm/core/entity/fields — the field input and its widgets (uploads,
 * images, file versions, rich text, polymorphic lookups) and the list's
 * advanced find and bulk edit, which use them (AA14-T6). The record list
 * opens the last two in `@defer` blocks, so a list downloads this entry only
 * when someone opens one; forms get it through `@attome/xrm/core/entity`.
 */
export * from './field/field-history/field-history.component';
export * from './field/field-input/field-input.component';
export * from './field/field-input/rollup-explain.component';
export * from './field/field-input/scan-to-values';
export * from './field/file-versions/file-versions.component';
export * from './field/image-upload/image-upload.component';
export * from './field/multi-attachment/multi-attachment.component';
export * from './field/polymorphic-lookup/polymorphic-lookup.component';
export * from './field/read-text.service';
export * from './field/rich-text-editor/rich-text-editor.component';
export * from './field/upload-pipeline';
export * from './list/advanced-find-panel.component';
export * from './list/bulk-edit-dialog.component';
export * from './services/record-change-notifier.service';
