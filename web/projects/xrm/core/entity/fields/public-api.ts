/*
 * @attome/xrm/core/entity/fields — the field input and its widgets (uploads,
 * images, file versions, rich text) and the list's
 * advanced find and bulk edit, which use them (AA14-T6). The record list
 * opens the last two in `@defer` blocks, so a list downloads this entry only
 * when someone opens one; forms get it through `@attome/xrm/core/entity`.
 */
export * from './field/attachment/attachment.component';
export * from './field/field-history/field-history.component';
export * from './field/field-input/field-input.component';
export * from './field/field-suggestion.service';
export * from './field/field-value/field-value.component';
export * from './field/field-input/rollup-explain.component';
export * from './field/field-input/scan-to-values';
export * from './field/file-versions/file-versions.component';
export * from './field/image-upload/image-upload.component';
export * from './field/read-text.service';
export * from './field/rich-text-editor/rich-text-editor.component';
export * from './field/upload-pipeline';
export * from './services/record-change-notifier.service';
