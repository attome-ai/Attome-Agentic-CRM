// A12-T3 — the record forms and their designer. Their own entry point, so only their routes load it.
export { FormDesignerComponent } from './form-designer.component';
export { FormListComponent } from './form-list.component';
export { FormUse, opensRecords } from './form-use.service';
export type { ChosenForms, FormFact } from './form-use.service';
export { FIELD_BUDGET, RELATED_BUDGET, checkForm, fits, fromDesign, placedFields, toDesign } from './form-doc';
export type { DesignDoc, DesignNode, FormCheck, FormDoc, RelatedDoc, SectionDoc, TabDoc } from './form-doc';
