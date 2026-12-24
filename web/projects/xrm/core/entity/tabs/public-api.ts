/*
 * @attome/xrm/core/entity/tabs — the platform record tabs (documents, notes,
 * communications, activities, consent, relationships) and the panels
 * and grids they show, apart from the record form itself (AA14-T6).
 * `RecordTabPanelsComponent` (in `@attome/xrm/core/entity`) fetches each when
 * its tab is first opened, so a form's first paint does not wait for them.
 * `recordTabDefs` and the tab ids are in `@attome/xrm/core/entity/data`,
 * which every form's `defineTabs` reads.
 */
export { ActivitiesPanelComponent } from './activities/activities-panel.component';
export { CommunicationsPanelComponent } from './communications/communications-panel.component';
export { EmailComposerComponent } from './communications/email-composer.component';
export { ConsentAdminService } from './consent/consent-admin.service';
export type { WithdrawConsentBody, ConsentRow } from './consent/consent-admin.service';
export { ConsentPanelComponent } from './consent/consent-panel.component';
export { DocumentFolderBrowserComponent } from './document-folder/document-folder-browser.component';
export { DocumentsPageComponent } from './document-folder/documents-page.component';
export { JoinedRecordsComponent } from './joined-records/joined-records.component';
export { NotesPanelComponent } from './notes/notes-panel.component';
export { RelatedGridComponent } from './related-grid/related-grid.component';
export type { RelatedGridFilter } from './related-grid/related-grid.component';
export { RelationshipExplorerComponent } from './relationship-explorer/relationship-explorer.component';
export type { ConnectedGroup, GraphEdge, TraverseRequest, TraverseResponse } from './relationship-explorer/relationship-explorer.component';
