/*
 * @attome/xrm/core/entity/shared — the record list's and the field widgets'
 * services and pure helpers (file upload, field checks, column filters,
 * advanced find, bulk jobs), without components (AA14-T6). Both
 * `core/entity/kit` and `core/entity/fields` import it, so neither imports
 * the other's code eagerly.
 */
export * from './field/field-checks';
export * from './field/file-upload.service';
export * from './list/advanced-find';
export * from './list/bulk-job-runner.service';
export * from './list/column-filters';
