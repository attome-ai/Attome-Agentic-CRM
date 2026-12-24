// The data governance pages of Administration: data quality, the data
// catalogue, lineage, the change feed, state models, master data and the data
// domains with their stewards.
//
// An entry point of their own: a route that loads `@attome/xrm/core/admin`
// does not download them as well.
export { DataQualityComponent }        from './data-quality/data-quality.component';
export { DataCatalogComponent }        from './data-catalog/data-catalog.component';
export { ChangeFeedComponent }         from './change-feed/change-feed.component';
export { StateModelsComponent }        from './state-models/state-models.component';
export { LineageComponent }            from './lineage/lineage.component';
export { MasterDataPageComponent }     from './master-data-page/master-data-page.component';
export { StewardInboxComponent }       from './steward-inbox/steward-inbox.component';
export { GovernanceCoverageComponent } from './coverage/governance-coverage.component';
export { GovernanceDomainsComponent }  from './domains/governance-domains.component';
// What a change to a field does to everything that uses it, for the pages that make such changes.
export { ImpactPanelComponent }        from './lineage/impact-panel.component';
export type { ImpactChange }           from './lineage/lineage.service';
