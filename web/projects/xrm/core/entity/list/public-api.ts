/*
 * @attome/xrm/core/entity/list — the generic record list (EntityListComponent)
 * and the parts only it uses: the grid editor, bulk edit, advanced find, mass
 * actions, bulk tags, the record type and template pickers (AA14-T6). Apart
 * from core/entity/kit, whose widgets the record form shares, so a form does
 * not download the list.  Imported by core/entity/list-page and by the screens
 * that embed a list.
 */
export { ImageThumbComponent } from './field/image-thumb/image-thumb.component';
export { EntityListComponent, resolveRouteTemplate } from './entity-list.component';
export { BulkTagComponent } from './record-tags/bulk-tag.component';
export { RecordTypePickerComponent } from './record-type-picker/record-type-picker.component';
export type { RecordTypeOption } from './record-type-picker/record-type-picker.component';
