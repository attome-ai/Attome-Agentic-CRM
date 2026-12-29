// @attome/xrm/core/admin/entity-metadata — the data model: record types, their fields and the diagram of both, and
// the Develop pages, where a change to it waits until it is published. They share one catalogue, `dataModel`.
export { EntityManagerComponent } from './list/entity-manager/entity-manager.component';
export { EntityEditorComponent } from './form/entity-editor/entity-editor.component';
// A1-T14: the data model as a diagram, with what uses a field before a change.
export { DataModelDiagramComponent } from './diagram/data-model-diagram.component';
export { dataModelAr, dataModelEn } from './diagram/data-model.i18n';
// T1-T1: the Develop start screen; AD4-T2: a whole draft app, reviewed and published.
export { DevelopStartComponent } from './develop/develop-start.component';
export { AppReviewComponent } from './develop/app-review.component';
