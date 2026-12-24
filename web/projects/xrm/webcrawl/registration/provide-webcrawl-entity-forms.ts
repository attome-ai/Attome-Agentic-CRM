import { EntityRouteRegistry } from '@attome/xrm/core/entity';
import { KnowledgeDataSourceFormComponent } from './knowledge-data-source/form/knowledge-data-source-form/knowledge-data-source-form.component';
import { KnowledgeDataItemFormComponent } from './knowledge-data-item/form/knowledge-data-item-form/knowledge-data-item-form.component';

// Its own entry point, as every other `*/registration`: importing the forms
// must not bring the pages for crawled sites along.
//
// Called from `EntityRouteRegistry.ensureLoaded`'s lazy `import()`, not
// eagerly — see that class's doc comment for why (260KB lazy-chunk cap).
export function registerWebcrawlEntityForms(registry: EntityRouteRegistry): void {
  registry.register('knowledge_data_source', { formComponent: KnowledgeDataSourceFormComponent });
  registry.register('knowledge_data_item', { formComponent: KnowledgeDataItemFormComponent });
}
