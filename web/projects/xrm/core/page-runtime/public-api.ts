// T2-T2 — the page runtime: renders a published page (the page kind) with
// its component palette, bindings, events and visibility rules. Its own
// entry point so only the routes that show pages load it.
export { PageRuntimeComponent } from './page-runtime.component';
export { PageNodeComponent } from './page-node.component';
export { PageContext } from './page-context';
export { PAGE_BLOCKS, findBlock, providePageBlocks } from './page-blocks';
export type { PageBlock } from './page-blocks';
export { NO_ROWS, PAGE_ROWS, PageDataService, listAddress, recordAddress } from './page-data.service';
export type { ComponentView, PageRows, PageSource, RowsAsked } from './page-data.service';
// T3-T2: a published custom component, hosted in a shadow root.
export {
  COMPONENT_MODULE_LOADER, CustomComponentHostComponent, DEFINE_TIMEOUT_MS, propertyValue, scriptModuleLoader,
} from './custom-component-host.component';
export type { ModuleLoader } from './custom-component-host.component';
export { LIST_ROWS, factFields, shownColumns, storyDate } from './page-parts';
export {
  PORTAL_HOME, PORTAL_PATHS, PORTAL_PLACES, bindingFilters, deviceOf, fillTarget, isVisible, staysInside, textProp,
} from './page-model';
export type {
  Device, PageBinding, PageCondition, PageDoc, PageEvent, PageNode, PageNodeType, PageProps, PageType, PageVisibility, VisibilityContext,
} from './page-model';
