// T2-T3 — the pages made here and their designer. Their own entry point, so only their routes load it.
export { PageDesignerComponent } from './page-designer.component';
export { PageListComponent } from './page-list.component';
export {
  LONGEST, MOST_CONDITIONS, MOST_LEVELS, MOST_PARTS, MOST_READS, checkPage, isOnPortal, nameFrom, newPage, newPart, partsOf, toDesign,
} from './page-doc';
export type { Found, NamedThing, PageCheck, PlacedPart, SourceKind } from './page-doc';
